# TetherLM

**Turn your USB-connected Android phone's NPU into a private, zero-cost local MCP sidecar for coding agents.**

Instead of sending 45,000-token production logs, stack traces, and secret-filled configs to cloud LLMs, **TetherLM** scrubs secrets locally, compresses logs and triages files on your phone's **Qualcomm Hexagon NPU** over USB-C, and sends only compact, sanitized summaries to Claude Code, Cursor, or Antigravity.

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

## Quick Start

```bash
git clone https://github.com/RajithSundar/tetherlm.git
cd tetherlm
npm install
npm run build

# 1. Detect your USB phone, verify Hexagon NPU, and print ready-to-paste MCP config
npm run init

# 2. Launch the live terminal HUD in a second terminal
npm run hud
```

## MCP Tools Exposed (stdio)

| Tool | What it does |
| :--- | :--- |
| `vault_status` | USB connection state, phone model, NPU backend, battery %, temp °C, circuit-breaker status, and cumulative tokens/\$ saved. |
| `private_summarize(file_path, question)` | Sandbox-checks path → reads locally → Stage-1 regex/entropy scrub → summarizes on phone NPU → Stage-2 egress scrub. |
| `compress_log(text \| file_path)` | Scrubs secrets → collapses routine `INFO`/`DEBUG` noise → extracts compact JSON errors on the phone NPU. |
| `triage_files(paths, criteria)` | Scans candidate workspace files on the phone NPU and returns only the relevant subset before the cloud model reads them. |

## Security & Safety Built In
- **Two-Stage Scrubber:** Deterministic regex + Shannon-entropy masking (AWS keys, Stripe keys, GitHub/Google/OpenAI tokens, JWTs, DB URIs, PEM private keys, emails, private IPs) runs both *before* and *after* the phone LLM.
- **Strict Workspace Sandbox + Denylist:** Blocks path traversal (`..`), symlink escapes, `~`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.npmrc`, `*.pem`, and `*.key`.
- **Thermal & Battery Circuit Breaker:** Automatically halts NPU inference if battery `< 20%` (while unplugged) or temperature `> 42 °C`, and unloads `llama-server` after 10 minutes idle.

---

## License

Dual-licensed under **AGPL-3.0-only** for open-source use (see [LICENSE](./LICENSE)). Commercial licensing is available for organizations that cannot comply with AGPL-3.0—please open an issue or contact the maintainer. Contributions require agreement to [CLA.md](./CLA.md).
