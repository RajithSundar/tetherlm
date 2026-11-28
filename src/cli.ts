#!/usr/bin/env node
import { AdbBridge } from "./adb.js";
import { runLiveHud } from "./hud.js";
import { runInitWizard } from "./init.js";
import { startStdioServer } from "./server.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] && !args[0].startsWith("-") ? args[0] : "serve";
  const root = parseFlag(args, "--root");
  const portStr = parseFlag(args, "--port");
  const backend = parseFlag(args, "--backend");
  const modelFile = parseFlag(args, "--model");

  switch (cmd) {
    case "serve":
      await startStdioServer({
        workspaceRoot: root,
        port: portStr ? Number(portStr) : undefined,
        backend,
        modelFile,
      });
      break;
    case "init":
    case "setup":
      await runInitWizard(root ?? process.cwd());
      break;
    case "hud":
      await runLiveHud(args.includes("--once"));
      break;
    case "status": {
      const bridge = new AdbBridge({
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
      console.error("Usage: tetherlm [serve | init | hud [--once] | status] [--root <dir>]");
      process.exit(1);
  }
}

main().catch((err) => {
  console.error("tetherlm fatal error:", err);
  process.exit(1);
});
