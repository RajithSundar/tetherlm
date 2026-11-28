import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { AdbBridge, findAdbBinary } from "./adb.js";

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

function getPlatformToolsUrl(): string {
  if (process.platform === "win32") {
    return "https://dl.google.com/android/repository/platform-tools-latest-windows.zip";
  }
  if (process.platform === "darwin") {
    return "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip";
  }
  return "https://dl.google.com/android/repository/platform-tools-latest-linux.zip";
}

async function ensureAdbAvailable(bridge: AdbBridge, allowInstall: boolean): Promise<boolean> {
  try {
    await bridge.runAdbRaw(["version"], 5000);
    return true;
  } catch {
    if (!allowInstall) return false;
  }

  console.log(`${CYAN}→ ADB not found on system. Downloading standalone Android platform-tools (~7 MB)...${RESET}`);
  const baseDir = path.join(os.homedir(), ".tetherlm");
  const zipPath = path.join(baseDir, "platform-tools.zip");
  await downloadWithResume(getPlatformToolsUrl(), zipPath, "platform-tools");

  if (process.platform === "win32") {
    await execFileAsync("powershell", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${baseDir.replace(/'/g, "''")}' -Force`,
    ]);
  } else {
    await execFileAsync("unzip", ["-o", "-q", zipPath, "-d", baseDir]);
    const adbBin = path.join(baseDir, "platform-tools", "adb");
    if (fs.existsSync(adbBin)) fs.chmodSync(adbBin, 0o755);
  }

  bridge.adbPath = findAdbBinary();
  await bridge.runAdbRaw(["version"], 5000);
  return true;
}

async function findLatestAndroidTarballUrl(
  isQualcomm: boolean
): Promise<{ tag: string; url: string; name: string }> {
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

function resolveMcpSpawnConfig(workspaceRoot: string, cliPath: string): {
  command: string;
  args: string[];
} {
  // If invoked from node_modules / npx cache, emit clean `npx -y tetherlm@latest`
  const normalized = cliPath.replace(/\\/g, "/");
  if (normalized.includes("/node_modules/")) {
    return {
      command: process.platform === "win32" ? "npx.cmd" : "npx",
      args: ["-y", "tetherlm@latest", "serve", "--root", path.resolve(workspaceRoot)],
    };
  }
  return {
    command: "node",
    args: [cliPath, "serve", "--root", path.resolve(workspaceRoot)],
  };
}

export interface InitOptions {
  checkOnly?: boolean;
  writeCursor?: boolean;
  writeClaude?: boolean;
}

export async function runInitWizard(
  workspaceRoot = process.cwd(),
  options: InitOptions = {}
): Promise<void> {
  const allowInstall = !options.checkOnly;
  const bridge = new AdbBridge();
  console.log(`\n${CYAN}${BOLD}tetherlm init${RESET} — Plug-and-Play USB Phone NPU Setup\n`);

  const adbOk = await ensureAdbAvailable(bridge, allowInstall);
  if (!adbOk) {
    console.log(`${RED}✖ ADB not found.${RESET} Run ${BOLD}npx tetherlm@latest init${RESET} to auto-install standalone ADB.`);
    process.exitCode = 1;
    return;
  }
  console.log(`${DIM}Using ADB:${RESET} ${bridge.adbPath}`);

  const telemetry = await bridge.getTelemetry();
  if (!telemetry.connected || !telemetry.serial) {
    const rawDevs = await bridge.runAdbRaw(["devices"]).catch(() => "");
    if (rawDevs.includes("unauthorized")) {
      console.log(`${YELLOW}⚠ Phone detected over USB, waiting for authorization.${RESET}`);
      console.log(`  Unlock your phone and tap ${BOLD}"Allow"${RESET} on the USB debugging prompt, then re-run.`);
    } else {
      console.log(`${RED}✖ No Android phone detected over USB.${RESET}`);
      console.log(`  1. Enable Developer Options → USB Debugging on your phone.`);
      console.log(`  2. Plug in via USB-C and tap "Allow".`);
      console.log(`  3. Re-run: ${BOLD}npx tetherlm@latest init${RESET}\n`);
    }
    process.exitCode = 1;
    return;
  }

  const isQualcomm = /qti|qualcomm|sm\d{4}/i.test(
    `${telemetry.socManufacturer ?? ""} ${telemetry.soc ?? ""}`
  );

  console.log(
    `${GREEN}✔ Phone connected:${RESET} ${BOLD}${telemetry.model}${RESET} (${telemetry.soc ?? "ARM64"}, Android ${telemetry.androidVersion ?? "?"})`
  );
  console.log(
    `  Battery: ${telemetry.batteryPct ?? "?"}% | Temp: ${telemetry.tempC?.toFixed(1) ?? "?"}°C | Free RAM: ${telemetry.freeRamMb ? `${(telemetry.freeRamMb / 1024).toFixed(1)} GB` : "?"}`
  );

  let ls = "";
  try {
    ls = await bridge.runAdb(
      ["shell", `ls -la ${bridge.deviceDir} 2>/dev/null || true`],
      telemetry.serial
    );
  } catch {
    // Ignore
  }

  let hasServer = ls.includes("llama-server");
  let hasModel = ls.includes(bridge.modelFile);
  const cacheDir = path.join(os.homedir(), ".tetherlm", "cache");

  if (!hasServer && allowInstall) {
    console.log(
      `\n${CYAN}→ Installing llama.cpp Android runtime (${isQualcomm ? "Snapdragon NPU/GPU" : "ARM64"})...${RESET}`
    );
    const rel = await findLatestAndroidTarballUrl(isQualcomm);
    const tarPath = path.join(cacheDir, rel.name);
    await downloadWithResume(rel.url, tarPath, `${rel.name} (${rel.tag})`);

    const extractDir = path.join(cacheDir, `extracted-${rel.tag}`);
    fs.mkdirSync(extractDir, { recursive: true });
    await execFileAsync("tar", ["-xzf", tarPath, "-C", extractDir]);

    await bridge.runAdb(["shell", `mkdir -p ${bridge.deviceDir}`], telemetry.serial);
    const toPush = walkFiles(extractDir).filter((f) => {
      const base = path.basename(f);
      return (
        base === "llama-server" ||
        base === "llama-bench" ||
        base === "llama-cli" ||
        base.includes(".so")
      );
    });

    console.log(`  Pushing ${toPush.length} runtime files to phone...`);
    for (const f of toPush) {
      await bridge.runAdb(["push", f, `${bridge.deviceDir}/`], telemetry.serial, 60_000);
    }
    await bridge.runAdb(
      [
        "shell",
        `chmod +x ${bridge.deviceDir}/llama-server ${bridge.deviceDir}/llama-bench ${bridge.deviceDir}/llama-cli 2>/dev/null || true`,
      ],
      telemetry.serial
    );
    hasServer = true;
  }

  if (!hasModel && allowInstall) {
    const modelUrl = process.env.TETHERLM_MODEL_URL ?? DEFAULT_HF_MODEL_URL;
    const localModel = path.join(cacheDir, bridge.modelFile);
    console.log(`\n${CYAN}→ Downloading ${bridge.modelFile} (resumable)...${RESET}`);
    await downloadWithResume(modelUrl, localModel, bridge.modelFile);
    console.log(`  Pushing ${bridge.modelFile} over USB-C to phone...`);
    await bridge.runAdb(
      ["push", localModel, `${bridge.deviceDir}/${bridge.modelFile}`],
      telemetry.serial,
      600_000
    );
    hasModel = true;
  }

  let detectedBackend = "CPU";
  if (hasServer) {
    console.log(`${GREEN}✔ On-device runtime:${RESET} ${bridge.deviceDir}/llama-server`);
    detectedBackend = await bridge.detectBestBackend(telemetry.serial);
    const label =
      detectedBackend === "HTP0"
        ? "HTP0 (Qualcomm Hexagon NPU)"
        : detectedBackend === "GPUOpenCL"
          ? "GPUOpenCL (Mobile OpenCL GPU)"
          : "CPU (ARM64)";
    console.log(`${GREEN}✔ Best accelerator:${RESET} ${BOLD}${label}${RESET}`);
  } else {
    console.log(
      `${YELLOW}⚠ Runtime not installed.${RESET} Run ${BOLD}npx tetherlm@latest init${RESET} without --check.`
    );
  }

  if (hasModel) {
    console.log(`${GREEN}✔ Model staged:${RESET} ${bridge.deviceDir}/${bridge.modelFile}`);
  } else {
    console.log(
      `${YELLOW}⚠ Model not staged.${RESET} Run ${BOLD}npx tetherlm@latest init${RESET} without --check.`
    );
  }

  try {
    await bridge.ensureForward(telemetry.serial);
    console.log(`${GREEN}✔ USB loopback:${RESET} localhost:${bridge.port} → phone:${bridge.port}`);
  } catch (e) {
    console.log(`${YELLOW}⚠ Could not bind adb forward:${RESET} ${(e as Error).message}`);
  }

  const cliPath = path.resolve(
    path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
    "cli.js"
  );
  const spawnCfg = resolveMcpSpawnConfig(workspaceRoot, cliPath);
  const serverEntry = {
    command: spawnCfg.command,
    args: spawnCfg.args,
    env: {
      TETHERLM_BACKEND: detectedBackend,
      TETHERLM_MODEL: bridge.modelFile,
    },
  };

  if (options.writeCursor) {
    const cursorPath = path.join(path.resolve(workspaceRoot), ".cursor", "mcp.json");
    fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
    let existingCfg: { mcpServers?: Record<string, unknown> } = {};
    if (fs.existsSync(cursorPath)) {
      try {
        existingCfg = JSON.parse(fs.readFileSync(cursorPath, "utf-8"));
      } catch {
        existingCfg = {};
      }
    }
    existingCfg.mcpServers = { ...(existingCfg.mcpServers ?? {}), tetherlm: serverEntry };
    fs.writeFileSync(cursorPath, JSON.stringify(existingCfg, null, 2) + "\n", "utf-8");
    console.log(`\n${GREEN}✔ Wrote Cursor MCP config:${RESET} ${cursorPath}`);
  }

  if (options.writeClaude) {
    try {
      await execFileAsync("claude", [
        "mcp",
        "add",
        "tetherlm",
        "-e",
        `TETHERLM_BACKEND=${detectedBackend}`,
        "-e",
        `TETHERLM_MODEL=${bridge.modelFile}`,
        "--",
        spawnCfg.command,
        ...spawnCfg.args,
      ]);
      console.log(`\n${GREEN}✔ Registered tetherlm in Claude Code!${RESET}`);
    } catch (e) {
      console.log(
        `\n${YELLOW}⚠ Could not invoke 'claude mcp add' automatically:${RESET} ${(e as Error).message}`
      );
    }
  }

  console.log(`\n${CYAN}${BOLD}MCP Config (Cursor / Antigravity / Claude Desktop):${RESET}\n`);
  console.log(JSON.stringify({ mcpServers: { tetherlm: serverEntry } }, null, 2));

  console.log(`\n${CYAN}${BOLD}Auto-Configure Shortcuts:${RESET}`);
  console.log(`  Cursor      : ${BOLD}npx tetherlm@latest init --cursor${RESET}`);
  console.log(`  Claude Code : ${BOLD}npx tetherlm@latest init --claude${RESET}`);
  console.log(
    `\n${DIM}Live HUD: ${BOLD}npx tetherlm@latest hud${RESET}${DIM} • Benchmark: ${BOLD}npx tetherlm@latest bench${RESET}${DIM} • Free RAM: ${BOLD}npx tetherlm@latest stop${RESET}\n`
  );
}
