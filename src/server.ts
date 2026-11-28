import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AdbBridge } from "./adb.js";
import { PhoneLlmClient, prefilterLog } from "./phone-llm.js";
import { assertSandboxedPath } from "./sandbox.js";
import { scrubText } from "./scrubber.js";
import { estimateSavingsUsd, loadStats, recordCall } from "./stats.js";

export interface ServerOptions {
  workspaceRoot?: string;
  port?: number;
  backend?: string;
  modelFile?: string;
}

export function createTetherLmServer(options: ServerOptions = {}): {
  server: McpServer;
  bridge: AdbBridge;
  llm: PhoneLlmClient;
} {
  const workspaceRoot = path.resolve(
    options.workspaceRoot ?? process.env.TETHERLM_ROOT ?? process.cwd()
  );
  const bridge = new AdbBridge({
    port: options.port,
    backend: options.backend,
    modelFile: options.modelFile,
  });
  const llm = new PhoneLlmClient(bridge.port);

  const server = new McpServer({
    name: "tetherlm",
    version: "0.2.0",
  });

  // 1. vault_status
  server.tool(
    "vault_status",
    "Check USB phone connection, NPU backend, battery %, temperature °C, circuit-breaker state, and cumulative cloud tokens & secrets saved.",
    {},
    async () => {
      const telemetry = await bridge.getTelemetry();
      const stats = loadStats();
      const usd = estimateSavingsUsd(stats.totalCloudTokensSaved);

      const payload = {
        phone: telemetry,
        workspaceRoot,
        cumulative: {
          calls: stats.totalCalls,
          cloudTokensSaved: stats.totalCloudTokensSaved,
          secretsBlocked: stats.totalSecretsBlocked,
          estSavingsUsd: usd,
        },
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    }
  );

  // 2. private_summarize
  server.tool(
    "private_summarize",
    "Read a workspace file locally, scrub all secrets/PII, summarize it on the USB phone NPU, and egress-scan the answer so raw secrets never reach the cloud.",
    {
      file_path: z.string().describe("Path to a file inside the workspace root."),
      question: z.string().describe("Specific question to answer from the file."),
    },
    async ({ file_path, question }) => {
      const safePath = assertSandboxedPath(file_path, workspaceRoot);
      const rawText = fs.readFileSync(safePath, "utf-8");
      const telemetry = await bridge.ensureReady();

      const rawTokens = await llm.countTokens(rawText);
      const ingress = scrubText(rawText);

      const res = await llm.chat(
        "You are a private local file summarizer for a coding agent. Answer the question concisely using ONLY non-secret facts. Never reproduce tokens, keys, passwords, or PII.",
        `Question: ${question}\n\nFile (${path.basename(safePath)}):\n${ingress.scrubbed}`,
        260
      );

      const egress = scrubText(res.content);
      const outTokens = await llm.countTokens(egress.scrubbed);
      const savedTokens = Math.max(0, rawTokens - outTokens);
      const totalSecrets = ingress.totalRedacted + egress.totalRedacted;

      recordCall(
        {
          tool: "private_summarize",
          inputTokens: rawTokens,
          outputTokens: outTokens,
          savedTokens,
          secretsBlocked: totalSecrets,
          latencyMs: res.latencyMs,
        },
        { deviceModel: telemetry.model, backend: telemetry.backend }
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                file: path.relative(workspaceRoot, safePath),
                answer: egress.scrubbed,
                metrics: {
                  rawTokens,
                  returnedTokens: outTokens,
                  tokensSaved: savedTokens,
                  secretsBlocked: totalSecrets,
                  phoneLatencyMs: res.latencyMs,
                  phoneTempC: telemetry.tempC,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 3. compress_log
  server.tool(
    "compress_log",
    "Scrub secrets, collapse routine log noise, and compress massive build/test/crash logs into compact JSON errors on the phone NPU.",
    {
      text: z.string().optional().describe("Raw log text to compress."),
      file_path: z
        .string()
        .optional()
        .describe("Optional workspace path to a log file (preferred over pasting huge logs)."),
    },
    async ({ text, file_path }) => {
      let rawLog = text ?? "";
      if (file_path) {
        const safePath = assertSandboxedPath(file_path, workspaceRoot);
        rawLog = fs.readFileSync(safePath, "utf-8");
      }
      if (!rawLog.trim()) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "Provide either text or file_path." }) }],
        };
      }

      const telemetry = await bridge.ensureReady();
      const rawTokens = await llm.countTokens(rawLog);
      const ingress = scrubText(rawLog);
      const pre = prefilterLog(ingress.scrubbed);

      const res = await llm.chat(
        "You are a log compression tool for a coding agent. Extract EVERY real error or failure into a compact JSON array with keys: file, function, symptom, detail. Output ONLY raw JSON, no markdown.",
        `Extract all errors from this filtered log:\n\n${pre.filtered}`,
        320
      );

      const egress = scrubText(res.content);
      const outTokens = await llm.countTokens(egress.scrubbed);
      const savedTokens = Math.max(0, rawTokens - outTokens);
      const totalSecrets = ingress.totalRedacted + egress.totalRedacted;
      const reductionPct = rawTokens > 0 ? Number(((savedTokens / rawTokens) * 100).toFixed(1)) : 0;

      recordCall(
        {
          tool: "compress_log",
          inputTokens: rawTokens,
          outputTokens: outTokens,
          savedTokens,
          secretsBlocked: totalSecrets,
          latencyMs: res.latencyMs,
        },
        { deviceModel: telemetry.model, backend: telemetry.backend }
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                compressed: egress.scrubbed,
                metrics: {
                  totalLines: pre.totalLines,
                  collapsedLines: pre.collapsedLines,
                  rawTokens,
                  returnedTokens: outTokens,
                  tokensSaved: savedTokens,
                  reductionPct,
                  secretsBlocked: totalSecrets,
                  phoneLatencyMs: res.latencyMs,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 4. triage_files
  server.tool(
    "triage_files",
    "Scan candidate workspace files locally on the phone NPU and return only the subset matching your criteria, saving cloud context tokens.",
    {
      paths: z.array(z.string()).min(1).describe("Candidate workspace file paths to triage."),
      criteria: z.string().describe("Bug description, symptom, or feature criteria to match."),
    },
    async ({ paths, criteria }) => {
      const telemetry = await bridge.ensureReady();
      const snippets: string[] = [];
      let totalSecrets = 0;
      let rawTokensTotal = 0;

      for (const p of paths) {
        const safePath = assertSandboxedPath(p, workspaceRoot);
        const rel = path.relative(workspaceRoot, safePath).replace(/\\/g, "/");
        const content = fs.readFileSync(safePath, "utf-8");
        rawTokensTotal += await llm.countTokens(content);
        const scrubbed = scrubText(content);
        totalSecrets += scrubbed.totalRedacted;
        // Cap per-file preview to keep triage fast within 16K context
        snippets.push(`### ${rel}\n${scrubbed.scrubbed.slice(0, 2500)}`);
      }

      const res = await llm.chat(
        "You are a file triage tool for a coding agent. Given candidate files and criteria, return ONLY a raw JSON array of the exact relative file paths that are directly relevant. No markdown, no extra text.",
        `Criteria:\n${criteria}\n\nCandidate files:\n${snippets.join("\n\n")}`,
        180
      );

      const egress = scrubText(res.content);
      totalSecrets += egress.totalRedacted;
      const outTokens = await llm.countTokens(egress.scrubbed);
      const savedTokens = Math.max(0, rawTokensTotal - outTokens);

      recordCall(
        {
          tool: "triage_files",
          inputTokens: rawTokensTotal,
          outputTokens: outTokens,
          savedTokens,
          secretsBlocked: totalSecrets,
          latencyMs: res.latencyMs,
        },
        { deviceModel: telemetry.model, backend: telemetry.backend }
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                relevantFiles: egress.scrubbed,
                metrics: {
                  filesScanned: paths.length,
                  rawTokensScanned: rawTokensTotal,
                  returnedTokens: outTokens,
                  tokensSaved: savedTokens,
                  secretsBlocked: totalSecrets,
                  phoneLatencyMs: res.latencyMs,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  return { server, bridge, llm };
}

export async function startStdioServer(options: ServerOptions = {}): Promise<void> {
  const { server, bridge } = createTetherLmServer(options);
  bridge.startTracking();

  const cleanup = () => {
    bridge.stopTracking();
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
