#!/usr/bin/env node
import { AdbBridge } from "./adb.js";
import { runPhoneBenchmark } from "./bench.js";
import { runDoctor } from "./doctor.js";
import { runLiveHud } from "./hud.js";
import { runInitWizard } from "./init.js";
import { startStdioServer } from "./server.js";

const VERSION = "0.3.1";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function printHelp(): void {
  console.log(`
tetherlm v${VERSION} — USB Android Phone NPU Sidecar for Coding Agents

Usage:
  npx tetherlm@latest init [--cursor] [--claude] [--check] [--root <dir>]
  npx tetherlm@latest serve [--root <dir>] [--backend auto|HTP0|GPUOpenCL|CPU]
  npx tetherlm@latest hud [--once]
  npx tetherlm@latest bench
  npx tetherlm@latest doctor
  npx tetherlm@latest stop
  npx tetherlm@latest status

Commands:
  init     Auto-install ADB + phone NPU runtime + Gemma 4 E2B, and configure MCP (--cursor / --claude)
  serve    Start the MCP server over stdio (default when no command is given)
  hud      Launch live terminal dashboard (tokens saved, secrets blocked, °C, battery)
  bench    Benchmark CPU vs GPU vs Hexagon NPU on your phone and output Markdown table
  doctor   Run a 6-step diagnostic check on ADB, USB auth, RAM, NPU drivers, and tunnel
  stop     Immediately unload llama-server from phone RAM and remove USB port forward
  status   Print current phone telemetry as JSON
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }

  const cmd = args[0] && !args[0].startsWith("-") ? args[0] : "serve";
  const root = parseFlag(args, "--root");
  const portStr = parseFlag(args, "--port");
  const backend = parseFlag(args, "--backend");
  const modelFile = parseFlag(args, "--model");
  const serial = parseFlag(args, "--serial");

  switch (cmd) {
    case "serve":
      await startStdioServer({
        workspaceRoot: root,
        serial,
        port: portStr ? Number(portStr) : undefined,
        backend,
        modelFile,
      });
      break;
    case "init":
    case "setup":
      await runInitWizard(root ?? process.cwd(), {
        checkOnly: args.includes("--check"),
        writeCursor: args.includes("--cursor"),
        writeClaude: args.includes("--claude"),
      });
      break;
    case "hud":
      await runLiveHud(args.includes("--once"));
      break;
    case "bench":
      await runPhoneBenchmark();
      break;
    case "doctor":
      await runDoctor();
      break;
    case "stop": {
      const bridge = new AdbBridge({
        serial,
        port: portStr ? Number(portStr) : undefined,
      });
      await bridge.unloadServer();
      await bridge.removeForward();
      console.log("✔ Unloaded llama-server from phone RAM and removed USB port forward.");
      break;
    }
    case "status": {
      const bridge = new AdbBridge({
        serial,
        port: portStr ? Number(portStr) : undefined,
        backend,
        modelFile,
      });
      const telemetry = await bridge.getTelemetry();
      console.log(JSON.stringify(telemetry, null, 2));
      break;
    }
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error("tetherlm fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
