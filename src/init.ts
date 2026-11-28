import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { AdbBridge } from "./adb.js";

const execFileAsync = promisify(execFile);

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const DEFAULT_HF_MODEL_URL =
  "https://huggingface.co/unsloth/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-Q4_0.gguf";

interface GhAsset {
  name: string;
  browser_download_url: string;
}

interface GhRelease {
  tag_name: string;
  assets: GhAsset[];
}

async function findLatestAndroidTarballUrl(isQualcomm: boolean): Promise<{ tag: string; url: string; name: string }> {
  const res = await fetch("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=12", {
    headers: { "User-Agent": "tetherlm-cli" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status} while checking llama.cpp releases.`);
  }
  const releases = (await res.json()) as GhRelease[];
  const preferredPattern = isQualcomm
    ? /bin-android-arm64-snapdragon\.tar\.gz$/i
    : /bin-android-arm64\.tar\.gz$/i;

  for (const rel of releases) {
    const match =
      rel.assets.find((a) => preferredPattern.test(a.name)) ??
      rel.assets.find((a) => /bin-android-arm64\.tar\.gz$/i.test(a.name));
    if (match) {
      return { tag: rel.tag_name, url: match.browser_download_url, name: match.name };
    }
  }
  throw new Error("Could not find an Android ARM64 tarball in recent ggml-org/llama.cpp releases.");
}

async function downloadWithResume(url: string, destPath: string, label: string): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const existing = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;

  const headers: Record<string, string> = { "User-Agent": "tetherlm-cli" };
  if (existing > 0) {
    headers["Range"] = `bytes=${existing}-`;
  }

  const res = await fetch(url, { headers, redirect: "follow" });
  if (res.status === 416) {
    // Already fully downloaded
    return;
  }
  if (!res.ok || !res.body) {
    throw new Error(`Failed downloading ${label}: HTTP ${res.status}`);
  }

  const isResume = res.status === 206 && existing > 0;
  const contentLen = Number(res.headers.get("content-length") ?? 0);
  const totalBytes = isResume ? existing + contentLen : contentLen;
  let downloaded = isResume ? existing : 0;

  const fileStream = fs.createWriteStream(destPath, { flags: isResume ? "a" : "w" });
  const nodeStream = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);

  let lastPrint = 0;
  for await (const chunk of nodeStream) {
    const buf = Buffer.from(chunk as Uint8Array);
    fileStream.write(buf);
    downloaded += buf.length;
    const now = Date.now();
    if (now - lastPrint > 250) {
      lastPrint = now;
      const mb = (downloaded / 1048576).toFixed(1);
      const totMb = totalBytes > 0 ? (totalBytes / 1048576).toFixed(1) : "?";
      const pct = totalBytes > 0 ? ((downloaded / totalBytes) * 100).toFixed(1) : "?";
      process.stdout.write(`\r  Downloading ${label}: ${mb} / ${totMb} MB (${pct}%)   `);
    }
  }
  await new Promise<void>((resolve, reject) => {
    fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
  });
  process.stdout.write("\n");
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

export async function runInitWizard(
  workspaceRoot = process.cwd(),
  options: { install?: boolean } = {}
): Promise<void> {
  const bridge = new AdbBridge();
  console.log(`\n${CYAN}${BOLD}tetherlm init${RESET} — USB Phone NPU Sidecar Setup\n`);
  console.log(`${DIM}Using ADB:${RESET} ${bridge.adbPath}`);

  const telemetry = await bridge.getTelemetry();
  if (!telemetry.connected || !telemetry.serial) {
    console.log(`${RED}✖ No authorized Android device detected over USB.${RESET}`);
    console.log(`  1. Enable Developer Options → USB Debugging on your Android phone.`);
    console.log(`  2. Connect via USB-C and tap "Allow" on the debugging prompt.`);
    console.log(`  3. Re-run: ${BOLD}npx tetherlm init --install${RESET}\n`);
    process.exitCode = 1;
    return;
  }

  const isQualcomm = /qti|qualcomm|sm\d{4}/i.test(
    `${telemetry.socManufacturer ?? ""} ${telemetry.soc ?? ""}`
  );

  console.log(
    `${GREEN}✔ Phone detected:${RESET} ${BOLD}${telemetry.model}${RESET} (${telemetry.soc ?? "ARM64"}, Android ${telemetry.androidVersion ?? "?"})`
  );
  console.log(
    `  Battery: ${telemetry.batteryPct ?? "?"}% | Temp: ${telemetry.tempC?.toFixed(1) ?? "?"}°C | Free RAM: ${telemetry.freeRamMb ? `${(telemetry.freeRamMb / 1024).toFixed(1)} GB` : "?"}`
  );

  let ls = "";
  try {
    ls = await bridge.runAdb(["shell", `ls -la ${bridge.deviceDir} 2>/dev/null || true`], telemetry.serial);
  } catch {
    // Ignore
  }

  let hasServer = ls.includes("llama-server");
  let hasModel = ls.includes(bridge.modelFile);

  const cacheDir = path.join(os.homedir(), ".tetherlm", "cache");

  if (!hasServer && options.install) {
    console.log(`\n${CYAN}→ Provisioning llama.cpp Android runtime (${isQualcomm ? "Snapdragon NPU/GPU" : "ARM64"})...${RESET}`);
    const rel = await findLatestAndroidTarballUrl(isQualcomm);
    const tarPath = path.join(cacheDir, rel.name);
    await downloadWithResume(rel.url, tarPath, `${rel.name} (${rel.tag})`);

    const extractDir = path.join(cacheDir, `extracted-${rel.tag}`);
    fs.mkdirSync(extractDir, { recursive: true });
    await execFileAsync("tar", ["-xzf", tarPath, "-C", extractDir]);

    await bridge.runAdb(["shell", `mkdir -p ${bridge.deviceDir}`], telemetry.serial);
    const allFiles = walkFiles(extractDir);
    const toPush = allFiles.filter((f) => {
      const base = path.basename(f);
      return (
        base === "llama-server" ||
        base === "llama-bench" ||
        base === "llama-cli" ||
        base.includes(".so")
      );
    });

    console.log(`  Pushing ${toPush.length} runtime binaries & libraries to ${bridge.deviceDir}...`);
    for (const f of toPush) {
      await bridge.runAdb(["push", f, `${bridge.deviceDir}/`], telemetry.serial, 60_000);
    }
    await bridge.runAdb(
      ["shell", `chmod +x ${bridge.deviceDir}/llama-server ${bridge.deviceDir}/llama-bench ${bridge.deviceDir}/llama-cli 2>/dev/null || true`],
      telemetry.serial
    );
    hasServer = true;
  }

  if (!hasModel && options.install) {
    const modelUrl = process.env.TETHERLM_MODEL_URL ?? DEFAULT_HF_MODEL_URL;
    const localModel = path.join(cacheDir, bridge.modelFile);
    console.log(`\n${CYAN}→ Downloading ${bridge.modelFile} (resumable)...${RESET}`);
    await downloadWithResume(modelUrl, localModel, bridge.modelFile);
    console.log(`  Pushing ${bridge.modelFile} over USB to ${bridge.deviceDir}...`);
    await bridge.runAdb(
      ["push", localModel, `${bridge.deviceDir}/${bridge.modelFile}`],
      telemetry.serial,
      600_000
    );
    hasModel = true;
  }

  let detectedBackend = "CPU";
  if (hasServer) {
    console.log(`${GREEN}✔ llama-server ready${RESET} in ${bridge.deviceDir}`);
    detectedBackend = await bridge.detectBestBackend(telemetry.serial);
    const label =
      detectedBackend === "HTP0"
        ? "HTP0 (Qualcomm Hexagon NPU)"
        : detectedBackend === "GPUOpenCL"
          ? "GPUOpenCL (Mobile OpenCL GPU)"
          : "CPU (ARM64)";
    console.log(`${GREEN}✔ Best Accelerator:${RESET} ${BOLD}${label}${RESET}`);
  } else {
    console.log(
      `${YELLOW}⚠ llama-server not yet installed on phone.${RESET} Run: ${BOLD}tetherlm init --install${RESET}`
    );
  }

  if (hasModel) {
    console.log(`${GREEN}✔ Model ready:${RESET} ${bridge.deviceDir}/${bridge.modelFile}`);
  } else {
    console.log(
      `${YELLOW}⚠ Model ${bridge.modelFile} not yet on phone.${RESET} Run: ${BOLD}tetherlm init --install${RESET}`
    );
  }

  try {
    await bridge.ensureForward(telemetry.serial);
    console.log(`${GREEN}✔ USB Port Forward:${RESET} localhost:${bridge.port} → phone:${bridge.port}`);
  } catch (e) {
    console.log(`${YELLOW}⚠ Could not bind adb forward:${RESET} ${(e as Error).message}`);
  }

  const cliPath = path.resolve(
    path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
    "cli.js"
  );
  const mcpConfig = {
    mcpServers: {
      tetherlm: {
        command: "node",
        args: [cliPath, "serve", "--root", path.resolve(workspaceRoot)],
        env: {
          TETHERLM_BACKEND: detectedBackend,
          TETHERLM_MODEL: bridge.modelFile,
        },
      },
    },
  };

  console.log(`\n${CYAN}${BOLD}1. Cursor / Antigravity / Claude Desktop (mcp_config.json):${RESET}\n`);
  console.log(JSON.stringify(mcpConfig, null, 2));

  console.log(`\n${CYAN}${BOLD}2. Claude Code One-Liner:${RESET}`);
  console.log(
    `  claude mcp add tetherlm -e TETHERLM_BACKEND=${detectedBackend} -- node "${cliPath}" serve --root "${path.resolve(workspaceRoot)}"`
  );

  console.log(
    `\n${DIM}Commands: ${BOLD}tetherlm hud${RESET}${DIM} (live dashboard) • ${BOLD}tetherlm bench${RESET}${DIM} (benchmark phone) • ${BOLD}tetherlm stop${RESET}${DIM} (free phone RAM)${RESET}\n`
  );
}
