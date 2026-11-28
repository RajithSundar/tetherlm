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
  androidVersion: string | null;
  soc: string | null;
  batteryPct: number | null;
  charging: boolean;
  tempC: number | null;
  freeRamMb: number | null;
  serverReady: boolean;
  backend: string;
  circuitBreakerTripped: boolean;
  circuitBreakerReason: string | null;
}

export interface AdbBridgeConfig {
  port?: number;
  deviceDir?: string;
  modelFile?: string;
  backend?: string;
  ctxSize?: number;
  idleUnloadMs?: number;
  minBatteryPct?: number;
  maxTempC?: number;
}

export function findAdbBinary(): string {
  if (process.env.ADB_PATH && fs.existsSync(process.env.ADB_PATH)) {
    return process.env.ADB_PATH;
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
          "/usr/local/bin/adb",
          "/usr/bin/adb",
        ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "adb";
}

export class AdbBridge extends EventEmitter {
  readonly adbPath: string;
  readonly port: number;
  readonly deviceDir: string;
  readonly modelFile: string;
  readonly backend: string;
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
    this.port = cfg.port ?? Number(process.env.TETHERLM_PORT ?? 8080);
    this.deviceDir = cfg.deviceDir ?? "/data/local/tmp/llama";
    this.modelFile = cfg.modelFile ?? process.env.TETHERLM_MODEL ?? "gemma-4-E2B-it-Q4_0.gguf";
    this.backend = cfg.backend ?? process.env.TETHERLM_BACKEND ?? "HTP0";
    this.ctxSize = cfg.ctxSize ?? 16384;
    this.idleUnloadMs = cfg.idleUnloadMs ?? 10 * 60 * 1000; // 10 minutes
    this.minBatteryPct = cfg.minBatteryPct ?? 20;
    this.maxTempC = cfg.maxTempC ?? 42.0;
  }

  async runAdb(args: string[], timeoutMs = 15000): Promise<string> {
    const { stdout } = await execFileAsync(this.adbPath, args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout.trim();
  }

  async getConnectedSerial(): Promise<string | null> {
    try {
      const out = await this.runAdb(["devices"]);
      const lines = out.split(/\r?\n/).slice(1);
      for (const line of lines) {
        const m = line.trim().match(/^(\S+)\s+device$/);
        if (m) return m[1];
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Event-driven plug/unplug detection using `adb track-devices`.
   * Automatically re-binds `adb forward` on reconnect.
   */
  startTracking(): void {
    if (this.trackerProc) return;
    try {
      const proc = spawn(this.adbPath, ["track-devices"], { stdio: ["ignore", "pipe", "ignore"] });
      this.trackerProc = proc;

      proc.stdout?.on("data", async (chunk: Buffer) => {
        const text = chunk.toString("utf-8");
        const m = text.match(/(\S+)\tdevice/);
        const newSerial = m ? m[1] : null;
        if (newSerial && newSerial !== this.connectedSerial) {
          this.connectedSerial = newSerial;
          this.emit("connected", newSerial);
          try {
            await this.ensureForward();
          } catch {
            // Will retry on next tool call
          }
        } else if (!newSerial && this.connectedSerial) {
          const prev = this.connectedSerial;
          this.connectedSerial = null;
          this.emit("disconnected", prev);
        }
      });

      proc.on("exit", () => {
        this.trackerProc = null;
      });
    } catch {
      // Non-fatal if adb not available yet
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

  async ensureForward(): Promise<void> {
    await this.runAdb(["forward", `tcp:${this.port}`, `tcp:${this.port}`]);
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

  async getTelemetry(): Promise<PhoneTelemetry> {
    const serial = await this.getConnectedSerial();
    if (!serial) {
      return {
        connected: false,
        serial: null,
        model: null,
        androidVersion: null,
        soc: null,
        batteryPct: null,
        charging: false,
        tempC: null,
        freeRamMb: null,
        serverReady: false,
        backend: this.backend,
        circuitBreakerTripped: true,
        circuitBreakerReason: "No authorized Android device connected via USB ADB.",
      };
    }

    let model: string | null = null;
    let androidVersion: string | null = null;
    let soc: string | null = null;
    let batteryPct: number | null = null;
    let charging = false;
    let tempC: number | null = null;
    let freeRamMb: number | null = null;

    try {
      const cmd = [
        'echo "MARKET=$(getprop ro.vendor.oplus.market.name)"',
        'echo "MODEL=$(getprop ro.product.model)"',
        'echo "ANDROID=$(getprop ro.build.version.release)"',
        'echo "SOC=$(getprop ro.soc.model)"',
        'dumpsys battery | grep -E "level:|temperature:|USB powered:|AC powered:"',
        'grep MemAvailable /proc/meminfo',
      ].join("; ");
      const out = await this.runAdb(["shell", cmd], 8000);

      const market = out.match(/MARKET=(.+)/)?.[1]?.trim();
      const rawModel = out.match(/MODEL=(.+)/)?.[1]?.trim();
      model = market || rawModel || serial;
      androidVersion = out.match(/ANDROID=(.+)/)?.[1]?.trim() ?? null;
      soc = out.match(/SOC=(.+)/)?.[1]?.trim() ?? null;

      const lvl = out.match(/level:\s*(\d+)/);
      if (lvl) batteryPct = Number(lvl[1]);
      const tmp = out.match(/temperature:\s*(\d+)/);
      if (tmp) tempC = Number(tmp[1]) / 10.0;
      charging = /USB powered:\s*true|AC powered:\s*true/i.test(out);

      const mem = out.match(/MemAvailable:\s*(\d+)\s*kB/);
      if (mem) freeRamMb = Math.round(Number(mem[1]) / 1024);
    } catch {
      // Partial telemetry still useful
    }

    try {
      await this.ensureForward();
    } catch {
      // Ignore
    }
    const serverReady = await this.isServerHealthy();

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
      androidVersion,
      soc,
      batteryPct,
      charging,
      tempC,
      freeRamMb,
      serverReady,
      backend: this.backend,
      circuitBreakerTripped,
      circuitBreakerReason,
    };
  }

  /**
   * Ensures phone is connected, passes battery/thermal circuit breaker,
   * forwards port, lazy-starts llama-server on Hexagon NPU if needed,
   * and resets the 10-minute idle unload timer.
   */
  async ensureReady(): Promise<PhoneTelemetry> {
    const telemetry = await this.getTelemetry();
    if (!telemetry.connected) {
      throw new Error(telemetry.circuitBreakerReason ?? "No ADB device connected.");
    }
    if (telemetry.circuitBreakerTripped) {
      throw new Error(`Circuit breaker active: ${telemetry.circuitBreakerReason}`);
    }

    await this.ensureForward();

    if (!telemetry.serverReady) {
      await this.startPhoneServer();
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
          `llama-server did not become healthy on port ${this.port}. Run 'tetherlm init' to set up your phone.`
        );
      }
    }

    this.resetIdleTimer();
    return telemetry;
  }

  private async startPhoneServer(): Promise<void> {
    const startScriptPath = `${this.deviceDir}/start_server.sh`;
    const scriptContent = [
      "#!/system/bin/sh",
      `cd ${this.deviceDir}`,
      `export LD_LIBRARY_PATH=${this.deviceDir}`,
      `export ADSP_LIBRARY_PATH="${this.deviceDir};/vendor/dsp/cdsp;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp"`,
      `exec ./llama-server -m ${this.modelFile} -dev ${this.backend} -ngl 99 -c ${this.ctxSize} -fa on --host 127.0.0.1 --port ${this.port}`,
    ].join("\n");

    const tmpLocal = path.join(os.tmpdir(), "tetherlm-start-server.sh");
    fs.writeFileSync(tmpLocal, scriptContent + "\n", "utf-8");
    await this.runAdb(["push", tmpLocal, startScriptPath]);
    await this.runAdb(["shell", `chmod +x ${startScriptPath}`]);
    await this.runAdb([
      "shell",
      `setsid ${startScriptPath} </dev/null >${this.deviceDir}/server.log 2>&1 &`,
    ]);
  }

  async unloadServer(): Promise<void> {
    try {
      await this.runAdb(["shell", "pkill -f llama-server || true"], 5000);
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
