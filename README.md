<p align="center">
  <img src="https://raw.githubusercontent.com/RajithSundar/tetherlm/main/assets/hero.svg" width="100%" alt="TetherLM: USB-C Android NPU sidecar for coding agents" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/tetherlm"><img src="https://img.shields.io/npm/v/tetherlm.svg" alt="npm version" /></a>
  <a href="https://github.com/RajithSundar/tetherlm/actions/workflows/ci.yml"><img src="https://github.com/RajithSundar/tetherlm/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://glama.ai/mcp/servers/RajithSundar/tetherlm"><img src="https://img.shields.io/badge/MCP-Glama-52525b.svg" alt="Glama MCP server" /></a>
  <a href="./LEADERBOARD.md"><img src="https://img.shields.io/badge/benchmarks-leaderboard-52525b.svg" alt="Device leaderboard" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License" /></a>
</p>

TetherLM is an MCP server that offloads heavy context work from Claude Code, Cursor, or Antigravity to an Android phone plugged in over USB-C.

When a coding agent inspects a long crash log or scans a large directory, it sends thousands of noisy lines and any credentials inside them to a cloud API. TetherLM sits in between. It strips secrets locally on your machine, sends the cleaned text over a `127.0.0.1` ADB tunnel to `llama-server` on your phone's NPU, and hands a short summary back to your editor. Your laptop keeps its RAM, nothing crosses Wi-Fi, and raw credentials stay local.

<p align="center">
  <img src="https://raw.githubusercontent.com/RajithSundar/tetherlm/main/assets/demo.gif" width="100%" alt="TetherLM product walkthrough showing local scrubbing, USB-C phone NPU offload, and CLI HUD" />
</p>

## Quick start

Turn on USB debugging on your Android phone, plug it into your computer over USB-C, and run:

```bash
npx tetherlm@latest init
```

The setup script checks for `adb` (downloading standalone Android platform-tools if missing), pushes the `llama.cpp` runtime and `Gemma 4 E2B` to `/data/local/tmp/llama`, and prints the MCP config for your editor.

To configure Cursor or Claude Code automatically:

```bash
npx tetherlm@latest init --cursor   # writes .cursor/mcp.json
npx tetherlm@latest init --claude   # registers via claude mcp add
```

To watch phone thermals, redacted secrets, and session stats in a second terminal:

```bash
npx tetherlm@latest hud
```

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/RajithSundar/tetherlm/main/assets/pipeline.svg" width="100%" alt="Four-step flow: raw crash log, local scrubber, phone NPU over USB, coding agent" />
</p>

1. Your coding agent calls a TetherLM tool instead of reading a large log or config directly.
2. TetherLM checks the file against the workspace sandbox (blocking `.ssh`, `.aws`, `.git`, and key files) and redacts structured credentials plus high-entropy tokens before anything leaves your PC.
3. The scrubbed text travels over a local `127.0.0.1` USB port forward to your phone's Qualcomm Hexagon NPU (falling back to OpenCL GPU or ARM64 CPU on other chips).
4. TetherLM runs a second redaction pass on the phone's response and returns compact JSON or a short summary over stdio.

## MCP tools

| Tool | What it takes | What it returns |
| :--- | :--- | :--- |
| `compress_log` | Raw log text or a workspace `file_path` (tails up to 5 MB) | JSON array of real errors (`file`, `function`, `symptom`, `detail`) |
| `triage_files` | Up to 40 workspace `paths` and a bug or feature description | JSON array of the files that match |
| `private_summarize` | Workspace `file_path` and a `question` | Short, egress-scrubbed answer with redaction counts |
| `private_diff` | Uncommitted `git diff` (or `git diff --staged`) | Pre-commit secret warning, change summary, and suggested commit title |
| `vault_status` | None | Connection state, phone model, NPU backend, temperature, battery, and free RAM |

## CLI and configuration

<details>
<summary><b>CLI commands and environment variables</b></summary>
<br/>

| Command | Description |
| :--- | :--- |
| `tetherlm init [--cursor] [--claude] [--check]` | Provision ADB, runtime, and model on your phone and print or write MCP config. |
| `tetherlm serve [--root <dir>]` | Start the MCP stdio server locked to `<dir>`. |
| `tetherlm hud [--once]` | Terminal view for temperature, battery, redacted secrets, and saved tokens. |
| `tetherlm bench` | Benchmark CPU, GPU, and NPU on your phone and print a Markdown table. |
| `tetherlm doctor` | Check ADB, USB authorization, RAM, runtime files, accelerator, and port forward. |
| `tetherlm stop` | Unload `llama-server` from phone RAM and remove the USB port forward. |

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `TETHERLM_BACKEND` | `auto` | `auto` (`HTP0`, then `GPUOpenCL`, then `CPU`), `HTP0`, `GPUOpenCL`, or `CPU`. |
| `TETHERLM_MODEL` | `gemma-4-E2B-it-Q4_0.gguf` | GGUF filename in `/data/local/tmp/llama`. |
| `TETHERLM_CTX` | `8192` | Context size for single-slot (`-np 1`) execution. |
| `TETHERLM_PORT` | `8080` | Localhost TCP port forwarded over USB ADB. |
| `TETHERLM_SERIAL` | *(auto)* | Pin a specific ADB serial (physical phones take priority over emulators). |
| `TETHERLM_ROOT` | `process.cwd()` | Workspace sandbox root directory. |
| `TETHERLM_ENDPOINT` | *(unset)* | Optional loopback `http://127.0.0.1:...` OpenAI-compatible server (e.g., local Ollama or `llama-server`) when no phone is attached. Non-loopback URLs are rejected. |
| `TETHERLM_ENDPOINT_MODEL` | `tetherlm-local` | Model name sent to `TETHERLM_ENDPOINT`. |

</details>

<details>
<summary><b>Security and phone safety</b></summary>
<br/>

- Repeated emails and private IPs get consistent per-call placeholders (`<REDACTED_EMAIL_1>`, `<REDACTED_EMAIL_2>`) so debugging relationships stay intact without exposing PII.
- Paths are canonicalized with `fs.realpathSync` and rejected if they touch `..`, `~`, `.git`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.npmrc`, `*.pem`, `*.key`, `*.kdbx`, or binary files.
- Untrusted log and file payloads are wrapped in escaped `<untrusted_data>` tags.
- Single-slot (`-np 1`) KV caching keeps memory usage low on daily phones, unloads automatically after 10 minutes idle, and trips a circuit breaker below `20%` battery (unplugged) or above `42 °C`.

Read the full threat model in [SECURITY.md](./SECURITY.md).

</details>

## Benchmarks

### Context reduction test

Tested on a 12-file Python service with 2 bugs inside a 500-line crash log (`OnePlus 15R`, `Snapdragon 8 Gen 5`, `Gemma 4 E2B Q4_0`):

| Metric | Cloud only | With TetherLM | Notes |
| :--- | ---: | ---: | :--- |
| Cloud input tokens | `47,016` | `898` | 98.1% reduction |
| Crash log tokens | `44,264` | `183` | 99.6% reduction into JSON errors |
| Secrets sent to cloud | `517` | `0` | AWS/Stripe/Anthropic keys, JWTs, DB URIs, emails, IPs |
| Phone temperature | `—` | `29.6 °C` (`+0.0 °C`) | Single-slot Hexagon NPU run |
| Unit tests after fix | `3/3 pass` | `3/3 pass` | Same patch without uploading raw logs |

### Hardware speed (OnePlus 15R)

Model: `gemma-4-E2B-it-Q4_0.gguf` (`2.82 GiB`, `llama.cpp b12833`, `-p 512 -n 128 -fa 1`)

| Backend | Device | Prompt (`pp512`) | Generation (`tg128`) | Temp after |
| :--- | :--- | ---: | ---: | ---: |
| CPU | Qualcomm Oryon (8 threads) | 547.8 tok/s | 14.81 tok/s | 28.6 °C |
| GPU | Adreno 829 (`OpenCL`) | 798.2 tok/s | 14.62 tok/s | 29.9 °C |
| NPU | Hexagon `HTP0` (v81) | 6,094.8 tok/s | 36.55 tok/s | 29.9 °C (+0.0 °C) |

Want to test your own phone? Run `npx tetherlm@latest bench` and add your result to [LEADERBOARD.md](./LEADERBOARD.md).

## License

Dual-licensed under AGPL-3.0-only ([LICENSE](./LICENSE)). Commercial licenses are available for organizations that cannot comply with AGPL-3.0; open an issue to inquire. Contributions follow [CONTRIBUTING.md](./CONTRIBUTING.md) and [CLA.md](./CLA.md).
