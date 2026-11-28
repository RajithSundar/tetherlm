import { AdbBridge } from "./adb.js";

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

interface BenchRow {
  backend: string;
  device: string;
  pp512: string;
  tg128: string;
  tempC: string;
}

function parseBenchTps(output: string, testName: "pp512" | "tg128"): string {
  for (const line of output.split(/\r?\n/)) {
    if (line.includes(testName) && line.includes("|")) {
      const cols = line
        .split("|")
        .map((c) => c.trim())
        .filter(Boolean);
      const tps = cols[cols.length - 1];
      if (tps) return `${tps} tok/s`;
    }
  }
  return "N/A";
}

export async function runPhoneBenchmark(): Promise<void> {
  const bridge = new AdbBridge();
  const t0 = await bridge.getTelemetry();
  if (!t0.connected || !t0.serial) {
    console.error(`${RED}✖ No authorized Android device connected via USB ADB.${RESET}`);
    process.exitCode = 1;
    return;
  }

  console.log(`\n${CYAN}${BOLD}tetherlm bench${RESET} — On-Device CPU vs GPU vs NPU Benchmark`);
  console.log(
    `Device: ${BOLD}${t0.model}${RESET} (${t0.soc ?? "ARM64"}, Android ${t0.androidVersion ?? "?"}) | Model: ${BOLD}${bridge.modelFile}${RESET}\n`
  );

  // Stop running llama-server temporarily so benchmark gets clean RAM & NPU access
  await bridge.unloadServer();

  const devsOut = await bridge.runAdb(
    [
      "shell",
      `cd ${bridge.deviceDir} && LD_LIBRARY_PATH=${bridge.deviceDir} ADSP_LIBRARY_PATH="${bridge.deviceDir};/vendor/dsp/cdsp;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp" ./llama-bench --list-devices 2>&1 || true`,
    ],
    t0.serial,
    10_000
  );

  const hasGpu = devsOut.includes("GPUOpenCL");
  const hasHtp = devsOut.includes("HTP0");

  const rows: BenchRow[] = [];

  const runSuite = async (label: string, deviceDesc: string, flags: string) => {
    process.stdout.write(`${YELLOW}→ Benchmarking ${label} (${deviceDesc})...${RESET}`);
    const out = await bridge.runAdb(
      [
        "shell",
        `cd ${bridge.deviceDir} && LD_LIBRARY_PATH=${bridge.deviceDir} ADSP_LIBRARY_PATH="${bridge.deviceDir};/vendor/dsp/cdsp;/vendor/lib/rfsa/adsp;/system/lib/rfsa/adsp" ./llama-bench -m ${bridge.modelFile} ${flags} -p 512 -n 128 -r 2 -fa 1 2>&1`,
      ],
      t0.serial,
      180_000
    );
    const after = await bridge.getTelemetry();
    const pp = parseBenchTps(out, "pp512");
    const tg = parseBenchTps(out, "tg128");
    const temp = after.tempC !== null ? `${after.tempC.toFixed(1)} °C` : "N/A";
    process.stdout.write(`\r${GREEN}✔ ${label.padEnd(5)}${RESET} (${deviceDesc}): pp512=${BOLD}${pp}${RESET}, tg128=${BOLD}${tg}${RESET} (${temp})\n`);
    rows.push({ backend: label, device: deviceDesc, pp512: pp, tg128: tg, tempC: temp });
  };

  await runSuite("CPU", `${t0.soc ?? "ARM64"} (8 threads)`, "-ngl 0 -t 8");
  if (hasGpu) {
    await runSuite("GPU", "Mobile OpenCL", "-dev GPUOpenCL -ngl 99 -t 4");
  }
  if (hasHtp) {
    await runSuite("NPU", "Qualcomm Hexagon HTP0", "-dev HTP0 -ngl 99 -t 4");
  }

  console.log(`\n${CYAN}${BOLD}Copy-paste Markdown Table (for GitHub / Reddit / HN):${RESET}\n`);
  console.log(`### ${t0.model} (${t0.soc ?? "ARM64"}, Android ${t0.androidVersion ?? "?"}) — \`${bridge.modelFile}\`\n`);
  console.log(`| Backend | Device | Prompt (\`pp512\`) | Generation (\`tg128\`) | Temp After |`);
  console.log(`| :--- | :--- | ---: | ---: | ---: |`);
  for (const r of rows) {
    const b = r.backend === "NPU" ? `**${r.backend}**` : r.backend;
    console.log(`| ${b} | ${r.device} | ${r.pp512} | ${r.tg128} | ${r.tempC} |`);
  }
  console.log(`\n${DIM}Submit your device to the TetherLM Leaderboard: https://github.com/RajithSundar/tetherlm/issues/new?template=hardware-benchmark.yml${RESET}\n`);
}
