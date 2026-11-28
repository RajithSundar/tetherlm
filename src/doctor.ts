import fs from "node:fs";
import { AdbBridge } from "./adb.js";

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

export async function runDoctor(): Promise<void> {
  const bridge = new AdbBridge();
  console.log(`\n${CYAN}${BOLD}tetherlm doctor${RESET} — System & Phone Diagnostic Checklist\n`);

  // 1. ADB binary
  const adbExists = fs.existsSync(bridge.adbPath) || bridge.adbPath === "adb";
  try {
    const ver = await bridge.runAdbRaw(["version"], 5000);
    console.log(`${GREEN}✔ [1/6] ADB Binary:${RESET} ${ver.split(/\r?\n/)[0]} (${bridge.adbPath})`);
  } catch {
    console.log(`${RED}✖ [1/6] ADB Binary not found.${RESET} Install Android SDK Platform-Tools and add 'adb' to PATH.`);
    process.exitCode = 1;
    return;
  }
  void adbExists;

  // 2. USB Device & Authorization
  const rawDevs = await bridge.runAdbRaw(["devices", "-l"]);
  if (rawDevs.includes("unauthorized")) {
    console.log(`${RED}✖ [2/6] Phone connected over USB, but USB Debugging is UNAUTHORIZED.${RESET}`);
    console.log(`        Unlock your phone and tap "Allow" on the USB debugging prompt.`);
    process.exitCode = 1;
    return;
  }

  const t = await bridge.getTelemetry();
  if (!t.connected || !t.serial) {
    console.log(`${RED}✖ [2/6] No Android device connected.${RESET} Check your USB-C cable and enable USB Debugging.`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `${GREEN}✔ [2/6] USB Phone Authorized:${RESET} ${BOLD}${t.model}${RESET} (serial ${t.serial}, Android ${t.androidVersion ?? "?"})`
  );

  // 3. RAM & Thermals
  const ramNote =
    t.totalRamMb && t.totalRamMb < 7000
      ? `${YELLOW}⚠ 8GB+ RAM recommended for 2B+ models (detected ${(t.totalRamMb / 1024).toFixed(1)} GB)${RESET}`
      : `${GREEN}✔ ${(t.totalRamMb ?? 0) > 0 ? `${((t.totalRamMb ?? 0) / 1024).toFixed(1)} GB total` : "OK"}${RESET}`;
  console.log(
    `${t.circuitBreakerTripped ? RED + "✖" : GREEN + "✔"} [3/6] Health & RAM:${RESET} ${ramNote}, ${t.freeRamMb ? `${(t.freeRamMb / 1024).toFixed(1)} GB free` : "?"}, ${t.tempC?.toFixed(1) ?? "?"}°C, ${t.batteryPct ?? "?"}% battery`
  );

  // 4. Staged Runtime & Model
  const ls = await bridge.runAdb(["shell", `ls -lh ${bridge.deviceDir} 2>/dev/null || true`], t.serial);
  const hasServer = ls.includes("llama-server");
  const hasModel = ls.includes(bridge.modelFile);
  if (hasServer && hasModel) {
    console.log(`${GREEN}✔ [4/6] On-Device Runtime & Model:${RESET} llama-server + ${bridge.modelFile} present`);
  } else {
    console.log(
      `${YELLOW}⚠ [4/6] Missing ${!hasServer ? "llama-server " : ""}${!hasModel ? bridge.modelFile : ""} in ${bridge.deviceDir}.${RESET}`
    );
    console.log(`        Run: ${BOLD}tetherlm init --install${RESET}`);
  }

  // 5. Hardware Accelerator
  const best = hasServer ? await bridge.detectBestBackend(t.serial) : "N/A";
  console.log(`${GREEN}✔ [5/6] Hardware Accelerator:${RESET} ${BOLD}${best}${RESET} (SoC: ${t.socManufacturer ?? ""} ${t.soc ?? "ARM64"})`);

  // 6. Port Forward & Server Status
  await bridge.ensureForward(t.serial);
  const healthy = await bridge.isServerHealthy();
  console.log(
    `${GREEN}✔ [6/6] USB Tunnel:${RESET} localhost:${bridge.port} bound (${healthy ? `${GREEN}llama-server active${RESET}` : `${DIM}lazy-start armed — will boot in ~5s on first MCP call${RESET}`})`
  );

  console.log(
    `\n${DIM}OEM Tip (OnePlus/OPPO/Xiaomi/Samsung): Keep "Disable adb authorization timeout" enabled in Developer Options for uninterrupted sessions.${RESET}\n`
  );
}
