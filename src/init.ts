import path from "node:path";
import { AdbBridge } from "./adb.js";

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

export async function runInitWizard(workspaceRoot = process.cwd()): Promise<void> {
  const bridge = new AdbBridge();
  console.log(`\n${CYAN}${BOLD}tetherlm init${RESET} — 2-Second USB Phone NPU Setup\n`);
  console.log(`${DIM}Using ADB:${RESET} ${bridge.adbPath}`);

  const telemetry = await bridge.getTelemetry();
  if (!telemetry.connected) {
    console.log(`${RED}✖ No authorized Android device detected over USB.${RESET}`);
    console.log(`  1. Enable Developer Options → USB Debugging on your Android phone.`);
    console.log(`  2. Connect via USB-C and tap "Allow" on the debugging prompt.`);
    console.log(`  3. Re-run: ${BOLD}npx tetherlm init${RESET}\n`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `${GREEN}✔ Phone detected:${RESET} ${BOLD}${telemetry.model}${RESET} (${telemetry.soc ?? "ARM64"}, Android ${telemetry.androidVersion ?? "?"})`
  );
  console.log(
    `  Battery: ${telemetry.batteryPct ?? "?"}% | Temp: ${telemetry.tempC?.toFixed(1) ?? "?"}°C | Free RAM: ${telemetry.freeRamMb ? `${(telemetry.freeRamMb / 1024).toFixed(1)} GB` : "?"}`
  );

  // Check if llama-server & model are already staged in /data/local/tmp/llama
  let hasServer = false;
  let hasModel = false;
  let detectedBackend = "CPU";

  try {
    const ls = await bridge.runAdb(["shell", `ls -la ${bridge.deviceDir} 2>/dev/null || true`]);
    hasServer = ls.includes("llama-server");
    hasModel = ls.includes(bridge.modelFile);
  } catch {
    // Ignore
  }

  if (hasServer) {
    console.log(`${GREEN}✔ llama-server found${RESET} in ${bridge.deviceDir}`);
    try {
      const devs = await bridge.runAdb([
        "shell",
        `cd ${bridge.deviceDir} && LD_LIBRARY_PATH=${bridge.deviceDir} ./llama-bench --list-devices 2>&1 || true`,
      ]);
      if (devs.includes("HTP0")) detectedBackend = "HTP0 (Qualcomm Hexagon NPU)";
      else if (devs.includes("GPUOpenCL")) detectedBackend = "GPUOpenCL (Adreno GPU)";
    } catch {
      // Ignore
    }
    console.log(`${GREEN}✔ Best Accelerator:${RESET} ${BOLD}${detectedBackend}${RESET}`);
  } else {
    console.log(`${YELLOW}⚠ llama-server not yet pushed to ${bridge.deviceDir}.${RESET}`);
    console.log(
      `  Download the latest Snapdragon Android tarball from https://github.com/ggml-org/llama.cpp/releases and push bin/ + lib/ to ${bridge.deviceDir}.`
    );
  }

  if (hasModel) {
    console.log(`${GREEN}✔ Model found:${RESET} ${bridge.deviceDir}/${bridge.modelFile}`);
  } else {
    console.log(`${YELLOW}⚠ Model ${bridge.modelFile} not yet pushed to ${bridge.deviceDir}.${RESET}`);
    console.log(
      `  Download from HuggingFace (unsloth/gemma-4-E2B-it-GGUF) and push to ${bridge.deviceDir}/${bridge.modelFile}.`
    );
  }

  // Ensure port forward is active
  try {
    await bridge.ensureForward();
    console.log(`${GREEN}✔ USB Port Forward:${RESET} localhost:${bridge.port} → phone:${bridge.port}`);
  } catch (e) {
    console.log(`${YELLOW}⚠ Could not bind adb forward:${RESET} ${(e as Error).message}`);
  }

  const cliPath = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "cli.js");
  const mcpConfig = {
    mcpServers: {
      tetherlm: {
        command: "node",
        args: [cliPath, "serve", "--root", path.resolve(workspaceRoot)],
        env: {
          TETHERLM_BACKEND: detectedBackend.startsWith("HTP0") ? "HTP0" : "GPUOpenCL",
          TETHERLM_MODEL: bridge.modelFile,
        },
      },
    },
  };

  console.log(`\n${CYAN}${BOLD}Ready-to-paste MCP Config (Claude Code / Cursor / Antigravity):${RESET}\n`);
  console.log(JSON.stringify(mcpConfig, null, 2));
  console.log(
    `\n${DIM}Tip: Run ${BOLD}tetherlm hud${RESET}${DIM} in a second terminal to watch live tokens saved, secrets blocked, and phone thermals.${RESET}\n`
  );
}
