import { AdbBridge } from "./adb.js";
import { estimateSavingsUsd, loadStats } from "./stats.js";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const MAGENTA = "\x1b[35m";

function colorTemp(tempC: number | null): string {
  if (tempC === null) return `${DIM}N/A${RESET}`;
  const s = `${tempC.toFixed(1)}°C`;
  if (tempC >= 40) return `${RED}${BOLD}${s}${RESET}`;
  if (tempC >= 36) return `${YELLOW}${s}${RESET}`;
  return `${GREEN}${s}${RESET}`;
}

function colorBattery(pct: number | null, charging: boolean): string {
  if (pct === null) return `${DIM}N/A${RESET}`;
  const icon = charging ? "⚡" : "🔋";
  const s = `${icon} ${pct}%`;
  if (pct < 20 && !charging) return `${RED}${BOLD}${s}${RESET}`;
  if (pct < 40) return `${YELLOW}${s}${RESET}`;
  return `${GREEN}${s}${RESET}`;
}

export async function renderHudFrame(bridge: AdbBridge): Promise<string> {
  const t = await bridge.getTelemetry();
  const stats = loadStats();
  const usd = estimateSavingsUsd(stats.totalCloudTokensSaved);
  const avgCompression =
    stats.totalRawInputTokens > 0
      ? ((stats.totalCloudTokensSaved / stats.totalRawInputTokens) * 100).toFixed(1)
      : "0.0";

  const statusBadge = t.connected
    ? t.serverReady
      ? `${GREEN}${BOLD}● ONLINE (${t.backend})${RESET}`
      : `${YELLOW}${BOLD}◐ USB READY (IDLE)${RESET}`
    : `${RED}${BOLD}○ DISCONNECTED${RESET}`;

  const lines: string[] = [
    `${CYAN}${BOLD}╔══════════════════════════════════════════════════════════════════════╗${RESET}`,
    `${CYAN}${BOLD}║${RESET}  ${BOLD}TETHERLM LIVE HUD${RESET}    ${DIM}USB Phone NPU Sidecar${RESET}          ${statusBadge}   `,
    `${CYAN}${BOLD}╠══════════════════════════════════════════════════════════════════════╣${RESET}`,
    `${CYAN}${BOLD}║${RESET}  Device   : ${BOLD}${t.model ?? "No phone detected"}${RESET} ${DIM}(${t.soc ?? "—"} | Android ${t.androidVersion ?? "—"})${RESET}`,
    `${CYAN}${BOLD}║${RESET}  Thermals : ${colorTemp(t.tempC)}   Battery: ${colorBattery(t.batteryPct, t.charging)}   Free RAM: ${t.freeRamMb ? `${(t.freeRamMb / 1024).toFixed(1)} GB` : "N/A"}`,
    `${CYAN}${BOLD}║${RESET}  Safety   : ${t.circuitBreakerTripped ? `${RED}${t.circuitBreakerReason}${RESET}` : `${GREEN}Circuit Breaker Armed (<20% batt / >42°C)${RESET}`}`,
    `${CYAN}${BOLD}╠══════════════════════════════════════════════════════════════════════╣${RESET}`,
    `${CYAN}${BOLD}║${RESET}  ${MAGENTA}${BOLD}Secrets Blocked${RESET}    : ${BOLD}${stats.totalSecretsBlocked.toLocaleString()}${RESET}`,
    `${CYAN}${BOLD}║${RESET}  ${GREEN}${BOLD}Cloud Tokens Saved${RESET} : ${BOLD}${stats.totalCloudTokensSaved.toLocaleString()}${RESET} ${DIM}(${avgCompression}% avg reduction across ${stats.totalCalls} calls)${RESET}`,
    `${CYAN}${BOLD}║${RESET}  ${YELLOW}${BOLD}Est. Cloud $ Saved${RESET} : ${BOLD}$${usd.sonnetUsd.toFixed(4)}${RESET} ${DIM}(Sonnet)${RESET}  /  ${BOLD}$${usd.opusUsd.toFixed(4)}${RESET} ${DIM}(Opus)${RESET}`,
    `${CYAN}${BOLD}╠══════════════════════════════════════════════════════════════════════╣${RESET}`,
    `${CYAN}${BOLD}║${RESET}  ${BOLD}Recent Phone NPU Calls:${RESET}`,
  ];

  if (stats.recentCalls.length === 0) {
    lines.push(`${CYAN}${BOLD}║${RESET}   ${DIM}(No tool calls recorded yet — connect your coding agent to tetherlm)${RESET}`);
  } else {
    for (const c of stats.recentCalls.slice(0, 5)) {
      const time = c.ts.slice(11, 19);
      const pct = c.inputTokens > 0 ? Math.round((c.savedTokens / c.inputTokens) * 100) : 0;
      lines.push(
        `${CYAN}${BOLD}║${RESET}   ${DIM}${time}${RESET}  ${CYAN}${c.tool.padEnd(18)}${RESET}  ${GREEN}-${pct}% (${c.savedTokens.toLocaleString()} tok)${RESET}  ${MAGENTA}${c.secretsBlocked} sec${RESET}  ${DIM}${c.latencyMs}ms${RESET}`
      );
    }
  }

  lines.push(
    `${CYAN}${BOLD}╚══════════════════════════════════════════════════════════════════════╝${RESET}`
  );
  lines.push(`${DIM}  Press Ctrl+C to exit HUD • Refreshing every 2s${RESET}`);
  return lines.join("\n");
}

export async function runLiveHud(once = false): Promise<void> {
  const bridge = new AdbBridge();
  if (once) {
    console.log(await renderHudFrame(bridge));
    return;
  }

  const draw = async () => {
    const frame = await renderHudFrame(bridge);
    process.stdout.write("\x1b[2J\x1b[H" + frame + "\n");
  };

  await draw();
  const timer = setInterval(() => {
    void draw();
  }, 2000);

  process.on("SIGINT", () => {
    clearInterval(timer);
    process.stdout.write("\n");
    process.exit(0);
  });
}
