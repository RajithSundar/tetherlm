# TetherLM

[![CI](https://github.com/RajithSundar/tetherlm/actions/workflows/ci.yml/badge.svg)](https://github.com/RajithSundar/tetherlm/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](./package.json)

**Turn your USB-connected Android phone's NPU into a private, zero-cost local MCP sidecar for coding agents.**

Instead of burning 45,000+ cloud tokens (and leaking API keys, JWTs, or prod URLs) every time your coding agent reads a crash log or searches a codebase, **TetherLM** scrubs secrets locally, offloads log compression, file triage, and diff auditing over USB-C to your phone's **Qualcomm Hexagon NPU** (or mobile GPU/CPU), and returns tiny, sanitized summaries to **Claude Code**, **Cursor**, or **Antigravity**.

```mermaid
flowchart LR
    Agent["Cloud Coding Agent<br/>(Claude / Cursor / Antigravity)"]
    MCP["TetherLM MCP Server<br/>Sandbox + Stage-1 Scrubber"]
    USB["USB-C ADB Tunnel<br/>(127.0.0.1 only)"]
    NPU["Android Phone NPU<br/>(Hexagon HTP0 • llama-server)"]

    Agent -- "MCP Tool Call" --> MCP
    MCP -- "Scrubbed + Pre-filtered" --> USB
    USB --> NPU
    NPU -- "Compact JSON / Summary" --> USB
    USB --> MCP
    MCP -- "Stage-2 Egress Verified<br/>(0 Secrets, -98% Tokens)" --> Agent
```

---

## Real Hardware Benchmarks (OnePlus 15R — Snapdragon 8 Gen 5 / SM8845)

Model: `gemma-4-E2B-it-Q4_0.gguf` (`2.82 GiB`, `llama.cpp b12833`, `-p 512 -n 128 -fa 1`)

| Backend | Device | Prompt (`pp512`) | Generation (`tg128`) | Battery Temp After |
| :--- | :--- | ---: | ---: | ---: |
| CPU | Oryon 8 threads | 547.8 tok/s | 14.81 tok/s | 28.6 °C |
| GPU | Adreno 829 (`OpenCL`) | 798.2 tok/s | 14.62 tok/s | 29.9 °C |
| **NPU** | **Hexagon `HTP0` (v81)** | **6,094.8 tok/s** | **36.55 tok/s** | **29.9 °C (+0.0 °C)** |

## Real A/B Savings (500-Line Secret-Filled Crash Log + 12-File Repo)

| Metric | Cloud Alone | With `tetherlm` (Hexagon NPU) | Savings |
| :--- | ---: | ---: | ---: |
| Cloud Input Tokens | `47,016` | **`898`** | **−98.1%** |
| Log Tokens Sent to Cloud | `44,264` | **`183–215`** | **−99.5%** |
| Secrets / PII Exposed to Cloud | `517` | **`0`** | **100% blocked** |
| Phone NPU Latency (3 calls) | — | **8.39 s** | Free local compute |
| Phone Temp Rise | — | **+0.0 °C** (`30.7 °C`) | Battery unchanged |

---

## Quick Start (2-Minute Setup)

1. Enable **Developer Options → USB Debugging** on your Android phone and plug it in via USB-C.
2. Clone, build, and auto-provision your phone:

```bash
git clone https://github.com/RajithSundar/tetherlm.git
cd tetherlm
npm install
npm run build

# Auto-detects phone, downloads llama.cpp Android NPU runtime + Gemma 4 E2B,
# pushes to /data/local/tmp/llama, and prints your ready-to-paste MCP config:
node dist/src/cli.js init --install
```

3. Watch live tokens saved, secrets blocked, and phone thermals in a second terminal:

```bash
npm run hud
```

```text
╔══════════════════════════════════════════════════════════════════════╗
║  TETHERLM LIVE HUD    USB Phone NPU Sidecar          ● ONLINE (HTP0)
╠══════════════════════════════════════════════════════════════════════╣
║  Device   : OnePlus 15R (SM8845 | Android 16)
║  Thermals : 30.0°C   Battery: ⚡ 79%   Free RAM: 3.1 GB
║  Safety   : Circuit Breaker Armed (<20% batt / >42°C)
╠══════════════════════════════════════════════════════════════════════╣
║  Secrets Blocked    : 508
║  Cloud Tokens Saved : 47,826 (99.5% avg reduction across 3 calls)
║  Est. Cloud $ Saved : $0.1435 (Sonnet)  /  $0.7174 (Opus)
╚══════════════════════════════════════════════════════════════════════╝
```

---

## CLI Commands

| Command | Description |
| :--- | :--- |
| `tetherlm init [--install]` | Detect phone, auto-download & push `llama-server` + `Gemma 4 E2B` (`--install`), and print MCP configs. |
| `tetherlm serve [--root <dir>]` | Start the stdio MCP server locked to `<dir>`. |
| `tetherlm hud [--once]` | Live terminal dashboard showing °C, battery, secrets blocked, and cloud \$ saved. |
| `tetherlm bench` | Benchmark CPU vs. GPU vs. NPU on your phone and generate a copy-paste Markdown table. |
| `tetherlm doctor` | 6-point diagnostic check (ADB, USB auth, RAM, NPU drivers, port tunnel). |
| `tetherlm stop` | Immediately unload `llama-server` from phone RAM and unbind USB port forward. |

---

## MCP Tools Exposed (stdio)

| Tool | What it does |
| :--- | :--- |
| `vault_status` | USB connection state, phone model, SoC, NPU backend, battery %, temp °C, RAM, circuit breaker, and cumulative savings. |
| `private_summarize(file_path, question)` | Sandbox-checks path → Stage-1 regex/entropy scrub → summarizes on phone NPU → Stage-2 egress scrub. |
| `compress_log(text \| file_path)` | Scrubs secrets → collapses routine `INFO`/`DEBUG` noise → extracts compact JSON errors on the phone NPU (tails logs up to 5 MB). |
| `triage_files(paths, criteria)` | Scans up to 40 candidate workspace files on the phone NPU and returns only the relevant subset. |
| `private_diff(staged?)` | Audits uncommitted `git diff` locally for accidental hardcoded secrets *before* `git commit`/`push` and summarizes changes on the phone NPU. |

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `TETHERLM_BACKEND` | `auto` | `auto` (`HTP0` → `GPUOpenCL` → `CPU`), `HTP0`, `GPUOpenCL`, or `CPU`. |
| `TETHERLM_MODEL` | `gemma-4-E2B-it-Q4_0.gguf` | GGUF filename inside `/data/local/tmp/llama`. |
| `TETHERLM_CTX` | `8192` | Context window for single-slot `-np 1` execution (tuned for minimal phone RAM impact). |
| `TETHERLM_PORT` | `8080` | Local/device TCP port forwarded over USB ADB. |
| `TETHERLM_SERIAL` | *(auto)* | Pin a specific ADB device serial (physical USB phones are prioritized over emulators automatically). |
| `TETHERLM_ROOT` | `process.cwd()` | Workspace sandbox root directory. |

---

## Security & Hardware Safety
- **Two-Stage Entity-Preserving Scrubber:** Masks 14+ secret formats plus high-entropy assignments both before and after the phone LLM, using per-call numbered tags (`<REDACTED_EMAIL_1>`) so debugging logic stays intact with zero PII exposure. See [SECURITY.md](./SECURITY.md).
- **Strict Sandbox + Denylist:** Resolves symlinks and blocks `..`, `~`, `.git`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.npmrc`, `*.pem`, `*.key`, and binary files.
- **Daily-Driver Friendly:** Single-slot `-np 1` memory profile, 10-minute automatic idle unload, and a thermal/battery circuit breaker (`< 20%` unplugged or `> 42 °C`).

---

## License

Dual-licensed under **AGPL-3.0-only** for open-source use (see [LICENSE](./LICENSE)). Commercial licensing is available for teams and enterprises that require a permissive license—open an issue or reach out to the maintainer. Contributions are governed by [CLA.md](./CLA.md) and [CONTRIBUTING.md](./CONTRIBUTING.md).
