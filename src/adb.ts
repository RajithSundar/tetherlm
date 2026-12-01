import { execFile, spawn, ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface PhoneTelemetry {
  connected: boolean;
  serial: string | null;
  model: string | null;
  manufacturer: string | null;
  androidVersion: string | null;
  soc: string | null;
  socManufacturer: string | null;
  batteryPct: number | null;
  charging: boolean;
  tempC: number | null;
  totalRamMb: number | null;
  freeRamMb: number | null;
  serverReady: boolean;
  backend: string;
  circuitBreakerTripped: boolean;
  circuitBreakerReason: string | null;
}

export interface AdbBridgeConfig {
  serial?: string;
  port?: number;
  deviceDir?: string;
  modelFile?: string;
  backend?: string;
  ctxSize?: number;
  idleUnloadMs?: number;
  minBatteryPct?: number;
  maxTempC?: number;
}

const SAFE_TOKEN_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_PATH_RE = /^\/[A-Za-z0-9._/-]+$/;

export function validatePort(port: number): number {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid port '${port}': must be an integer between 1024 and 65535.`);
  }
  return port;
}

export function validateSafeToken(value: string, label: string): string {
  if (!SAFE_TOKEN_RE.test(value) || value.includes("..")) {
    throw new Error(`Unsafe ${label} value '${value}'.`);
  }
  return value;
}

export function validateDeviceDir(dir: string): string {
  if (!SAFE_PATH_RE.test(dir) || dir.includes("..")) {
    throw new Error(`Unsafe deviceDir '${dir}'.`);
  }
  return dir;
}

export function selectPreferredSerial(adbDevicesOutput: string, preferred?: string): string | null {
  const lines = adbDevicesOutput.split(/\r?\n/).slice(1);
  const authorized: string[] = [];
  for (const line of lines) {
    const m = line.trim().match(/^(\S+)\s+device(?:\s|$)/);
    if (m) authorized.push(m[1]);
  }
  if (authorized.length === 0) return null;
  if (preferred && authorized.includes(preferred)) return preferred;

  // Prefer physical USB phones over Android Studio emulators (`emulator-5554`)
  const physical = authorized.find((s) => !s.startsWith("emulator-"));
  return physical ?? authorized[0];
}

export function getManagedAdbPath(): string {
  const bin = process.platform === "win32" ? "adb.exe" : "adb";
  return path.join(os.homedir(), ".tetherlm", "platform-tools", bin);
}

export function findAdbBinary(): string {
  if (process.env.ADB_PATH && fs.existsSync(process.env.ADB_PATH)) {
    return process.env.ADB_PATH;
  }
  const managed = getManagedAdbPath();
  if (fs.existsSync(managed)) {
    return managed;
  }
  const home = os.homedir();
  const candidates =
    process.platform === "win32"
      ? [
          path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk", "platform-tools", "adb.exe"),
          "C:\\platform-tools\\adb.exe",
          "C:\\Android\\platform-tools\\adb.exe",
        ]
      : [
          path.join(home, "Library", "Android", "sdk", "platform-tools", "adb"),
          path.join(home, "Android", "Sdk", "platform-tools", "adb"),
          "/opt/homebrew/bin/adb",
          "/usr/local/bin/adb",
          "/usr/bin/adb",
        ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "adb";
}

export class AdbBridge extends EventEmitter {
  adbPath: string;
  readonly preferredSerial?: string;
  readonly port: number;
  readonly deviceDir: string;
  readonly modelFile: string;
  backend: string;
  readonly ctxSize: number;
  readonly idleUnloadMs: number;
  readonly minBatteryPct: number;
  readonly maxTempC: number;

  private trackerProc: ChildProcess | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private connectedSerial: string | null = null;

  constructor(cfg: AdbBridgeConfig = {}) {
    super();
    this.adbPath = findAdbBinary();
    this.preferredSerial = cfg.serial ?? process.env.TETHERLM_SERIAL;
    this.port = validatePort(cfg.port ?? Number(process.env.TETHERLM_PORT ?? 8080));
    this.deviceDir = validateDeviceDir(cfg.deviceDir ?? "/data/local/tmp/llama");
    this.modelFile = validateSafeToken(
      cfg.modelFile ?? process.env.TETHERLM_MODEL ?? "gemma-4-E2B-it-Q4_0.gguf",
      "modelFile"
    );
    this.backend = validateSafeToken(
      cfg.backend ?? process.env.TETHERLM_BACKEND ?? "auto",
      "backend"
    );
    // Single-slot 8192 context saves ~1.5 GB RAM on 12 GB phones vs default 4-slot 16K
    this.ctxSize = cfg.ctxSize ?? Number(process.env.TETHERLM_CTX ?? 8192);
    this.idleUnloadMs = cfg.idleUnloadMs ?? 10 * 60 * 1000;
    this.minBatteryPct = cfg.minBatteryPct ?? 20;
    this.maxTempC = cfg.maxTempC ?? 42.0;
  }

  async runAdbRaw(args: string[], timeoutMs = 15_000): Promise<string> {
    const { stdout } = await execFileAsync(this.adbPath, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
  }

  async runAdb(args: string[], serial?: string | null, timeoutMs = 15_000): Promise<string> {
    const target = serial ?? this.connectedSerial ?? (await this.getConnectedSerial());
    const fullArgs = target ? ["-s", target, ...args] : args;
    return this.runAdbRaw(fullArgs, timeoutMs);
  }

  async getConnectedSerial(): Promise<string | null> {
    try {
      const out = await this.runAdbRaw(["devices"]);
      const chosen = selectPreferredSerial(out, this.preferredSerial);
      this.connectedSerial = chosen;
      return chosen;
    } catch {
      return null;
    }
  }

  /**
   * Event-driven plug/unplug detection using `adb track-devices`.
   */
  startTracking(): void {
    if (this.trackerProc) return;
    try {
      const proc = spawn(this.adbPath, ["track-devices"], { stdio: ["ignore", "pipe", "ignore"] });
      this.trackerProc = proc;

      proc.stdout?.on("data", async (chunk: Buffer) => {
        const text = chunk.toString("utf-8");
        const nextSerial = selectPreferredSerial("List of devices attached\n" + text, this.preferredSerial);
        if (nextSerial && nextSerial !== this.connectedSerial) {
          this.connectedSerial = nextSerial;
          this.emit("connected", nextSerial);
          try {
            await this.ensureForward(nextSerial);
          } catch {
            // Will retry on next tool call
          }
        } else if (!nextSerial && this.connectedSerial) {
          const prev = this.connectedSerial;
          this.connectedSerial = null;
          this.emit("disconnected", prev);
        }
      });

      // A missing or unrunnable adb is reported asynchronously, so try/catch cannot see it
      proc.on("error", () => {
        this.trackerProc = null;
      });

      proc.on("exit", () => {
        this.trackerProc = null;
      });
    } catch {
      // Non-fatal
    }
  }

  stopTracking(): void {
    if (this.trackerProc) {
      this.trackerProc.kill();
      this.trackerProc = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async ensureForward(serial?: string | null): Promise<void> {
    await this.runAdb(["forward", `tcp:${this.port}`, `tcp:${this.port}`], serial);
  }

  async removeForward(serial?: string | null): Promise<void> {
    try {
      await this.runAdb(["forward", "--remove", `tcp:${this.port}`], serial, 5000);
    } catch {
      // Ignore if not bound
    }
  }

  async isServerHealthy(): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Auto-detects the fastest accelerator available on the connected Android phone:
   * Hexagon NPU (`HTP0`) -> Adreno/Mali OpenCL GPU (`GPUOpenCL`) -> ARM64 `CPU`.
   */
  async detectBestBackend(serial?: string | null): Promise<string> {
    if (this.backend !== "auto") return this.backend;
    try {
      const devs = await this.runAdb(
        [
          "shell",
          `cd ${this.deviceDir} && LD_LIBRARY_PATH=${this.deviceDir} ADSP_LIBRARY_PATH="${this.deviceDir};/vendor/dsp/cdsp;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp" ./llama-bench --list-devices 2>&1 || true`,
        ],
        serial,
        8000
      );
      if (devs.includes("HTP0")) {
        this.backend = "HTP0";
      } else if (devs.includes("GPUOpenCL")) {
        this.backend = "GPUOpenCL";
      } else {
        this.backend = "CPU";
      }
    } catch {
      this.backend = "CPU";
    }
    return this.backend;
  }

  async getTelemetry(): Promise<PhoneTelemetry> {
    const serial = await this.getConnectedSerial();
    if (!serial) {
      return {
        connected: false,
        serial: null,
        model: null,
        manufacturer: null,
        androidVersion: null,
        soc: null,
        socManufacturer: null,
        batteryPct: null,
        charging: false,
        tempC: null,
        totalRamMb: null,
        freeRamMb: null,
        serverReady: false,
        backend: this.backend,
        circuitBreakerTripped: true,
        circuitBreakerReason: "No authorized Android device connected via USB ADB.",
      };
    }

    let model: string | null = null;
    let manufacturer: string | null = null;
    let androidVersion: string | null = null;
    let soc: string | null = null;
    let socManufacturer: string | null = null;
    let batteryPct: number | null = null;
    let charging = false;
    let tempC: number | null = null;
    let totalRamMb: number | null = null;
    let freeRamMb: number | null = null;

    try {
      const cmd = [
        'echo "MFG=$(getprop ro.product.manufacturer)"',
        'echo "MARKET1=$(getprop ro.product.marketname)"',
        'echo "MARKET2=$(getprop ro.vendor.oplus.market.name)"',
        'echo "MODEL=$(getprop ro.product.model)"',
        'echo "ANDROID=$(getprop ro.build.version.release)"',
        'echo "SOC_MFG=$(getprop ro.soc.manufacturer)"',
        'echo "SOC=$(getprop ro.soc.model)"',
        'dumpsys battery | grep -E "level:|temperature:|USB powered:|AC powered:|Wireless powered:"',
        'grep -E "MemTotal:|MemAvailable:" /proc/meminfo',
      ].join("; ");
      const out = await this.runAdb(["shell", cmd], serial, 8000);

      manufacturer = out.match(/MFG=(.+)/)?.[1]?.trim() || null;
      const m1 = out.match(/MARKET1=(.+)/)?.[1]?.trim();
      const m2 = out.match(/MARKET2=(.+)/)?.[1]?.trim();
      const rawModel = out.match(/MODEL=(.+)/)?.[1]?.trim();
      model = m1 || m2 || (manufacturer && rawModel ? `${manufacturer} ${rawModel}` : rawModel) || serial;
      androidVersion = out.match(/ANDROID=(.+)/)?.[1]?.trim() || null;
      socManufacturer = out.match(/SOC_MFG=(.+)/)?.[1]?.trim() || null;
      soc = out.match(/SOC=(.+)/)?.[1]?.trim() || null;

      const lvl = out.match(/level:\s*(\d+)/);
      if (lvl) batteryPct = Number(lvl[1]);
      const tmp = out.match(/temperature:\s*(\d+)/);
      if (tmp) tempC = Number(tmp[1]) / 10.0;
      charging = /(?:USB|AC|Wireless) powered:\s*true/i.test(out);

      const memTot = out.match(/MemTotal:\s*(\d+)\s*kB/);
      if (memTot) totalRamMb = Math.round(Number(memTot[1]) / 1024);
      const memAvail = out.match(/MemAvailable:\s*(\d+)\s*kB/);
      if (memAvail) freeRamMb = Math.round(Number(memAvail[1]) / 1024);
    } catch {
      // Partial telemetry still useful
    }

    try {
      await this.ensureForward(serial);
    } catch {
      // Ignore
    }
    const serverReady = await this.isServerHealthy();
    const resolvedBackend = this.backend === "auto" ? await this.detectBestBackend(serial) : this.backend;

    let circuitBreakerTripped = false;
    let circuitBreakerReason: string | null = null;
    if (tempC !== null && tempC > this.maxTempC) {
      circuitBreakerTripped = true;
      circuitBreakerReason = `Thermal limit reached (${tempC.toFixed(1)}°C > ${this.maxTempC}°C).`;
    } else if (batteryPct !== null && batteryPct < this.minBatteryPct && !charging) {
      circuitBreakerTripped = true;
      circuitBreakerReason = `Battery too low (${batteryPct}% < ${this.minBatteryPct}% and not charging).`;
    }

    return {
      connected: true,
      serial,
      model,
      manufacturer,
      androidVersion,
      soc,
      socManufacturer,
      batteryPct,
      charging,
      tempC,
      totalRamMb,
      freeRamMb,
      serverReady,
      backend: resolvedBackend,
      circuitBreakerTripped,
      circuitBreakerReason,
    };
  }

  async ensureReady(): Promise<PhoneTelemetry> {
    const telemetry = await this.getTelemetry();
    if (!telemetry.connected || !telemetry.serial) {
      throw new Error(telemetry.circuitBreakerReason ?? "No ADB device connected.");
    }
    if (telemetry.circuitBreakerTripped) {
      throw new Error(`Circuit breaker active: ${telemetry.circuitBreakerReason}`);
    }

    await this.ensureForward(telemetry.serial);

    if (!telemetry.serverReady) {
      await this.startPhoneServer(telemetry.serial, telemetry.backend);
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (await this.isServerHealthy()) {
          telemetry.serverReady = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 750));
      }
      if (!telemetry.serverReady) {
        throw new Error(
          `llama-server did not become healthy on port ${this.port}. Run 'tetherlm init --install' or 'tetherlm doctor'.`
        );
      }
    }

    this.resetIdleTimer();
    return telemetry;
  }

  private async startPhoneServer(serial: string, resolvedBackend: string): Promise<void> {
    const startScriptPath = `${this.deviceDir}/start_server.sh`;
    const nglArgs = resolvedBackend === "CPU" ? "-ngl 0" : `-dev ${resolvedBackend} -ngl 99`;
    // -np 1 restricts KV cache to 1 single slot, saving ~1.5 GB RAM on the user's phone
    const scriptContent = [
      "#!/system/bin/sh",
      `cd ${this.deviceDir}`,
      `export LD_LIBRARY_PATH=${this.deviceDir}`,
      `export ADSP_LIBRARY_PATH="${this.deviceDir};/vendor/dsp/cdsp;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp"`,
      `exec ./llama-server -m ${this.modelFile} ${nglArgs} -np 1 -c ${this.ctxSize} -fa on --host 127.0.0.1 --port ${this.port}`,
    ].join("\n");

    const tmpLocal = path.join(os.tmpdir(), "tetherlm-start-server.sh");
    fs.writeFileSync(tmpLocal, scriptContent + "\n", "utf-8");
    await this.runAdb(["push", tmpLocal, startScriptPath], serial);
    await this.runAdb(["shell", `chmod +x ${startScriptPath}`], serial);
    await this.runAdb(
      ["shell", `setsid ${startScriptPath} </dev/null >${this.deviceDir}/server.log 2>&1 &`],
      serial
    );
  }

  async unloadServer(): Promise<void> {
    try {
      await this.runAdb(["shell", "pkill -f llama-server || true"], null, 5000);
    } catch {
      // Ignore if already stopped
    }
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      void this.unloadServer();
    }, this.idleUnloadMs);
    this.idleTimer.unref();
  }
}
