<p align="center">
  <img src="https://raw.githubusercontent.com/RajithSundar/tetherlm/main/assets/hero.svg" width="100%" alt="TetherLM overview and terminal HUD" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/tetherlm"><img src="https://img.shields.io/npm/v/tetherlm.svg" alt="npm version" /></a>
  <a href="https://github.com/RajithSundar/tetherlm/actions/workflows/ci.yml"><img src="https://github.com/RajithSundar/tetherlm/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://glama.ai/mcp/servers/RajithSundar/tetherlm"><img src="https://img.shields.io/badge/MCP-Glama-52525b.svg" alt="Glama MCP server" /></a>
  <a href="./LEADERBOARD.md"><img src="https://img.shields.io/badge/benchmarks-leaderboard-52525b.svg" alt="Device leaderboard" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License" /></a>
</p>

When Claude Code, Cursor, or Antigravity reads a production crash log or searches a repository, you pay frontier token rates to upload tens of thousands of lines of noise, along with any API keys, JWTs, and internal URLs inside them.

Meanwhile, an Android phone sitting on your desk has a dedicated NPU idling at 0%.

TetherLM connects the two over USB-C. It scrubs credentials on your machine, runs log compression, file triage, and diff review locally on your phone's NPU, and returns a short, sanitized summary to your coding agent.

<p align="center">
  <img src="https://raw.githubusercontent.com/RajithSundar/tetherlm/main/assets/demo.gif" width="100%" alt="Split-screen demo showing Claude Code calling TetherLM on the left and the phone NPU HUD on the right" />
</p>

## Setup

Enable **USB debugging** on your Android phone, plug it in over USB-C, and run:

```bash
# Installs standalone ADB (if missing), phone NPU runtime, and Gemma 4 E2B
npx tetherlm@latest init
```

Wire it directly into your editor:

```bash
npx tetherlm@latest init --cursor   # Writes .cursor/mcp.json
npx tetherlm@latest init --claude   # Registers via claude mcp add
```

Open a second terminal to inspect live phone thermals, redacted secrets, and token savings:

```bash
npx tetherlm@latest hud
```

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/RajithSundar/tetherlm/main/assets/pipeline.svg" width="100%" alt="Four-step pipeline: raw crash log, local scrubber, phone NPU over USB, coding agent" />
</p>

1. TetherLM blocks sensitive paths (`.ssh`, `.aws`, `.git`, `*.pem`) and masks 14+ credential formats plus high-entropy strings before anything leaves your PC.
2. Your phone's Qualcomm Hexagon NPU (with fallback to mobile OpenCL GPU or ARM64 CPU) compresses crash logs and filters candidate files over a `127.0.0.1` USB loopback.
3. A second scrubber pass checks the phone's output before returning it over MCP stdio, keeping secrets out of cloud context.

## Measured impact

Tested on a 12-file Python service with 2 bugs inside a 500-line production crash log (`OnePlus 15R`, `Snapdragon 8 Gen 5`, `Gemma 4 E2B Q4_0`):

| Metric | Without TetherLM | With TetherLM | Notes |
| :--- | ---: | ---: | :--- |
| Cloud input tokens | `47,016` | **`898`** | 98.1% reduction |
| Crash log tokens | `44,264` | **`183`** | 99.6% reduction into JSON root causes |
| Secrets sent to cloud | `517` | **`0`** | Masks AWS/Stripe/Anthropic keys, JWTs, DB URIs, emails, IPs |
| Phone temperature | `—` | **`29.6 °C` (`+0.0 °C`)** | Single-slot Hexagon NPU execution |
| Unit tests after fix | `3/3 pass` | **`3/3 pass`** | Same bug fix without uploading the raw log |

## MCP tools

| Tool | Input | Output returned to cloud agent |
| :--- | :--- | :--- |
| `compress_log` | Raw log string or workspace `file_path` (tails up to 5 MB) | JSON array of errors (`file`, `function`, `symptom`, `detail`) |
| `triage_files` | Up to 40 workspace `paths` + bug/feature `criteria` | JSON array of matching file paths |
| `private_summarize` | Workspace `file_path` + `question` | Short, egress-scrubbed answer with secret counts |
| `private_diff` | Uncommitted `git diff` (or `git diff --staged`) | Pre-commit secret warning + change summary + commit title |
| `vault_status` | None | Phone model, NPU backend, °C, battery %, free RAM, cumulative savings |

## Reference

<details>
<summary><b>Hardware benchmarks (OnePlus 15R)</b></summary>
<br/>

Model: `gemma-4-E2B-it-Q4_0.gguf` (`2.82 GiB`, `llama.cpp b12833`, `-p 512 -n 128 -fa 1`)

| Backend | Device | Prompt (`pp512`) | Generation (`tg128`) | Temp after |
| :--- | :--- | ---: | ---: | ---: |
| CPU | Qualcomm Oryon (8 threads) | 547.8 tok/s | 14.81 tok/s | 28.6 °C |
| GPU | Adreno 829 (`OpenCL`) | 798.2 tok/s | 14.62 tok/s | 29.9 °C |
| **NPU** | **Hexagon `HTP0` (v81)** | **6,094.8 tok/s** | **36.55 tok/s** | **29.9 °C (+0.0 °C)** |

Run `npx tetherlm@latest bench` on your own phone and check [**LEADERBOARD.md**](./LEADERBOARD.md) to add your device.

</details>

<details>
<summary><b>CLI commands and environment variables</b></summary>
<br/>

| Command | Description |
| :--- | :--- |
| `tetherlm init [--cursor] [--claude] [--check]` | Install ADB, runtime, and model on your phone and output or write MCP config. |
| `tetherlm serve [--root <dir>]` | Start the MCP stdio server locked to `<dir>`. |
| `tetherlm hud [--once]` | Terminal view for °C, battery, redacted secrets, and saved tokens. |
| `tetherlm bench` | Benchmark CPU, GPU, and NPU on your phone and print a Markdown table. |
| `tetherlm doctor` | 6-step check across ADB, USB auth, RAM, runtime, NPU, and port forward. |
| `tetherlm stop` | Unload `llama-server` from phone RAM and remove USB port forward. |

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `TETHERLM_BACKEND` | `auto` | `auto` (`HTP0`, then `GPUOpenCL`, then `CPU`), `HTP0`, `GPUOpenCL`, or `CPU`. |
| `TETHERLM_MODEL` | `gemma-4-E2B-it-Q4_0.gguf` | GGUF filename inside `/data/local/tmp/llama`. |
| `TETHERLM_CTX` | `8192` | Context size for single-slot (`-np 1`) execution. |
| `TETHERLM_PORT` | `8080` | Localhost TCP port forwarded over USB ADB. |
| `TETHERLM_SERIAL` | *(auto)* | Pin a specific ADB device serial (physical USB preferred over emulators). |
| `TETHERLM_ROOT` | `process.cwd()` | Workspace sandbox root directory. |

</details>

<details>
<summary><b>Security model and phone safety</b></summary>
<br/>

- Repeated emails and private IPs receive consistent per-call placeholders (`<REDACTED_EMAIL_1>`, `<REDACTED_EMAIL_2>`) so debugging relationships stay clear without exposing PII.
- Paths are canonicalized with `fs.realpathSync` and blocked if they reference `..`, `~`, `.git`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.npmrc`, `*.pem`, `*.key`, `*.kdbx`, or binary files.
- External log and file contents are wrapped in escaped `<untrusted_data>` tags.
- Single-slot (`-np 1`) KV caching leaves 3+ GB RAM free on 12 GB phones, unloads after 10 minutes idle, and trips a circuit breaker if battery drops below `20%` (unplugged) or temperature exceeds `42 °C`.

Full threat model in [SECURITY.md](./SECURITY.md).

</details>

## License

Dual-licensed under **AGPL-3.0-only** ([LICENSE](./LICENSE)). Commercial licensing is available for organizations integrating TetherLM into proprietary software; open an issue to get in touch. Contributions follow [CONTRIBUTING.md](./CONTRIBUTING.md) and [CLA.md](./CLA.md).
