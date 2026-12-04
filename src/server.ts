import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AdbBridge, type PhoneTelemetry } from "./adb.js";
import {
  estimateTokensFast,
  PhoneLlmClient,
  prefilterLog,
  stripMarkdownFences,
  validateLocalEndpoint,
  wrapUntrustedInput,
} from "./phone-llm.js";
import { readSandboxedTextFile, SandboxError } from "./sandbox.js";
import { scrubText } from "./scrubber.js";
import { estimateSavingsUsd, loadStats, recordCall } from "./stats.js";

const execFileAsync = promisify(execFile);

export interface ServerOptions {
  workspaceRoot?: string;
  serial?: string;
  port?: number;
  backend?: string;
  modelFile?: string;
  endpoint?: string;
  endpointModel?: string;
}

function errorReply(err: unknown) {
  const isSandbox = err instanceof SandboxError;
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            error: message,
            category: isSandbox ? "SANDBOX_DENIED" : "PHONE_BRIDGE_ERROR",
          },
          null,
          2
        ),
      },
    ],
  };
}

export function createTetherLmServer(options: ServerOptions = {}): {
  server: McpServer;
  bridge: AdbBridge;
  llm: PhoneLlmClient;
} {
  const workspaceRoot = path.resolve(
    options.workspaceRoot ?? process.env.TETHERLM_ROOT ?? process.cwd()
  );
  const localEndpointRaw = options.endpoint ?? process.env.TETHERLM_ENDPOINT;
  const localEndpoint = localEndpointRaw ? validateLocalEndpoint(localEndpointRaw) : null;
  const endpointModel =
    options.endpointModel ?? process.env.TETHERLM_ENDPOINT_MODEL ?? "tetherlm-local";

  const bridge = new AdbBridge({
    serial: options.serial,
    port: options.port,
    backend: options.backend,
    modelFile: options.modelFile,
  });
  const llm = localEndpoint
    ? new PhoneLlmClient(localEndpoint, endpointModel)
    : new PhoneLlmClient(bridge.port, endpointModel);

  const localEndpointTelemetry = (): PhoneTelemetry => ({
    connected: true,
    serial: localEndpoint,
    manufacturer: null,
    model: `Local endpoint (${endpointModel})`,
    soc: "localhost",
    socManufacturer: null,
    androidVersion: null,
    batteryPct: null,
    charging: true,
    tempC: null,
    freeRamMb: null,
    totalRamMb: null,
    backend: "LOCAL_HTTP",
    serverReady: true,
    circuitBreakerTripped: false,
    circuitBreakerReason: null,
  });

  const ensureInferenceReady = async (): Promise<PhoneTelemetry> => {
    if (localEndpoint) return localEndpointTelemetry();
    return bridge.ensureReady();
  };

  const getTelemetry = async (): Promise<PhoneTelemetry> => {
    if (localEndpoint) return localEndpointTelemetry();
    return bridge.getTelemetry();
  };

  const server = new McpServer({
    name: "tetherlm",
    version: "0.3.3",
  });

  // 1. vault_status
  server.registerTool(
    "vault_status",
    {
      title: "Vault Status",
      description:
        "Check USB phone connection, SoC, NPU backend, battery %, temperature °C, RAM, circuit-breaker state, and cumulative cloud tokens & secrets saved.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const telemetry = await getTelemetry();
        const stats = loadStats();
        const usd = estimateSavingsUsd(stats.totalCloudTokensSaved);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  phone: telemetry,
                  workspaceRoot,
                  cumulative: {
                    calls: stats.totalCalls,
                    cloudTokensSaved: stats.totalCloudTokensSaved,
                    secretsBlocked: stats.totalSecretsBlocked,
                    estSavingsUsd: usd,
                  },
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return errorReply(err);
      }
    }
  );

  // 2. private_summarize
  server.registerTool(
    "private_summarize",
    {
      title: "Private File Summarizer",
      description:
        "Read a workspace file locally, scrub all secrets/PII, summarize it on the USB phone NPU, and egress-scan the answer so raw secrets never reach the cloud.",
      inputSchema: {
        file_path: z.string().describe("Path to a UTF-8 text file inside the workspace root."),
        question: z.string().describe("Specific question to answer from the file."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ file_path, question }) => {
      try {
        const { safePath, content: rawText } = readSandboxedTextFile(file_path, workspaceRoot);
        const telemetry = await ensureInferenceReady();

        const rawTokens = estimateTokensFast(rawText);
        const ingress = scrubText(rawText);

        const res = await llm.chat(
          "You are a private local file summarizer for a coding agent. Answer the question concisely using ONLY non-secret facts. Never reproduce tokens, keys, passwords, or PII.",
          `Question: ${question}\n\n${wrapUntrustedInput(path.basename(safePath), ingress.scrubbed)}`,
          260
        );

        const egress = scrubText(res.content);
        const outTokens = res.completionTokens || estimateTokensFast(egress.scrubbed);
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
                  file: path.relative(workspaceRoot, safePath).replace(/\\/g, "/"),
                  answer: egress.scrubbed,
                  metrics: {
                    rawTokens,
                    returnedTokens: outTokens,
                    tokensSaved: savedTokens,
                    secretsBlocked: totalSecrets,
                    redactedCategories: ingress.counts,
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
      } catch (err) {
        return errorReply(err);
      }
    }
  );

  // 3. compress_log
  server.registerTool(
    "compress_log",
    {
      title: "Private Log Compressor",
      description:
        "Scrub secrets, collapse routine log noise, and compress massive build/test/crash logs into compact JSON errors on the phone NPU.",
      inputSchema: {
        text: z.string().optional().describe("Raw log text to compress."),
        file_path: z
          .string()
          .optional()
          .describe("Optional workspace path to a log file (preferred over pasting huge logs; tails up to 5 MB)."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ text, file_path }) => {
      try {
        let rawLog = text ?? "";
        let truncatedBytes = 0;
        if (file_path) {
          const readRes = readSandboxedTextFile(file_path, workspaceRoot, {
            maxBytes: 5 * 1024 * 1024,
            tailIfLarger: true,
          });
          rawLog = readRes.content;
          truncatedBytes = readRes.truncatedBytes;
        }
        if (!rawLog.trim()) {
          return errorReply(new Error("Provide non-empty 'text' or 'file_path'."));
        }

        const telemetry = await ensureInferenceReady();
        const rawTokens = estimateTokensFast(rawLog);
        const ingress = scrubText(rawLog);
        const pre = prefilterLog(ingress.scrubbed);

        const res = await llm.chat(
          "You are a log compression tool for a coding agent. Extract EVERY real error or failure into a compact JSON array with keys: file, function, symptom, detail. Output ONLY raw JSON, no markdown.",
          `Extract all errors from this filtered log:\n\n${wrapUntrustedInput("log", pre.filtered)}`,
          340
        );

        const cleaned = stripMarkdownFences(res.content);
        const egress = scrubText(cleaned);
        const outTokens = res.completionTokens || estimateTokensFast(egress.scrubbed);
        const savedTokens = Math.max(0, rawTokens - outTokens);
        const totalSecrets = ingress.totalRedacted + egress.totalRedacted;
        const reductionPct =
          rawTokens > 0 ? Number(((savedTokens / rawTokens) * 100).toFixed(1)) : 0;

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
                    truncatedBytes,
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
      } catch (err) {
        return errorReply(err);
      }
    }
  );

  // 4. triage_files
  server.registerTool(
    "triage_files",
    {
      title: "Local File Triage",
      description:
        "Scan candidate workspace files locally on the phone NPU and return only the subset matching your criteria, saving cloud context tokens.",
      inputSchema: {
        paths: z.array(z.string()).min(1).max(40).describe("Candidate workspace file paths to triage (up to 40)."),
        criteria: z.string().describe("Bug description, symptom, or feature criteria to match."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ paths, criteria }) => {
      try {
        const telemetry = await ensureInferenceReady();
        const snippets: string[] = [];
        let totalSecrets = 0;
        let rawTokensTotal = 0;

        for (const p of paths) {
          const { safePath, content } = readSandboxedTextFile(p, workspaceRoot);
          const rel = path.relative(workspaceRoot, safePath).replace(/\\/g, "/");
          rawTokensTotal += estimateTokensFast(content);
          const scrubbed = scrubText(content);
          totalSecrets += scrubbed.totalRedacted;
          snippets.push(`### ${rel}\n${scrubbed.scrubbed.slice(0, 2000)}`);
        }

        const res = await llm.chat(
          "You are a file triage tool for a coding agent. Given candidate files and criteria, return ONLY a raw JSON array of the exact relative file paths that are directly relevant. No markdown, no extra text.",
          `Criteria:\n${criteria}\n\n${wrapUntrustedInput("candidate_files", snippets.join("\n\n"))}`,
          200
        );

        const cleaned = stripMarkdownFences(res.content);
        const egress = scrubText(cleaned);
        totalSecrets += egress.totalRedacted;
        const outTokens = res.completionTokens || estimateTokensFast(egress.scrubbed);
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
      } catch (err) {
        return errorReply(err);
      }
    }
  );

  // 5. private_diff
  server.registerTool(
    "private_diff",
    {
      title: "Private Git Diff Audit",
      description:
        "Audit uncommitted git changes locally for accidental secrets (before git commit/push) and summarize the diff on the phone NPU.",
      inputSchema: {
        staged: z.boolean().optional().describe("If true, inspects `git diff --staged`; otherwise `git diff`."),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ staged }) => {
      try {
        const gitArgs = staged ? ["diff", "--staged"] : ["diff"];
        const { stdout } = await execFileAsync("git", gitArgs, {
          cwd: workspaceRoot,
          maxBuffer: 8 * 1024 * 1024,
        });

        if (!stdout.trim()) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ summary: "No git changes found.", secretAudit: {} }, null, 2),
              },
            ],
          };
        }

        const telemetry = await ensureInferenceReady();
        const rawTokens = estimateTokensFast(stdout);
        const ingress = scrubText(stdout);

        const res = await llm.chat(
          "You are a concise git diff reviewer. Summarize the key code changes in 3-5 bullet points and suggest a conventional commit title. Never output secrets.",
          wrapUntrustedInput("git_diff", ingress.scrubbed.slice(0, 18_000)),
          280
        );

        const egress = scrubText(res.content);
        const outTokens = res.completionTokens || estimateTokensFast(egress.scrubbed);
        const savedTokens = Math.max(0, rawTokens - outTokens);
        const totalSecrets = ingress.totalRedacted + egress.totalRedacted;

        recordCall(
          {
            tool: "private_diff",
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
                  secretWarning:
                    ingress.totalRedacted > 0
                      ? `WARNING: Detected ${ingress.totalRedacted} potential secret(s)/PII in git diff before commit!`
                      : "Clean: 0 secrets detected in git diff.",
                  secretAudit: ingress.counts,
                  summary: egress.scrubbed,
                  metrics: {
                    rawTokens,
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
      } catch (err) {
        return errorReply(err);
      }
    }
  );

  return { server, bridge, llm };
}

export async function startStdioServer(options: ServerOptions = {}): Promise<void> {
  const { server, bridge } = createTetherLmServer(options);
  const usesLocalEndpoint = Boolean(options.endpoint ?? process.env.TETHERLM_ENDPOINT);
  if (!usesLocalEndpoint) {
    bridge.startTracking();
  }

  const cleanup = () => {
    bridge.stopTracking();
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
