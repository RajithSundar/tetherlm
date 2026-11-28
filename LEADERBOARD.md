# TetherLM Android Device Leaderboard

Real-world on-device inference speeds measured across USB-connected Android phones running **`gemma-4-E2B-it-Q4_0.gguf`** (`2.82 GiB`, `-p 512 -n 128 -fa 1`).

---

## Add Your Phone in 60 Seconds

Plug in your Android phone with **USB Debugging** enabled and run:

```bash
npx tetherlm@latest init
npx tetherlm@latest bench
```

Copy the generated Markdown table and either:
- **Open a PR** adding your row to the **Verified Community Benchmarks** table below, or
- **[Submit a 1-Click Benchmark Issue](https://github.com/RajithSundar/tetherlm/issues/new?template=hardware-benchmark.yml)**.

---

## Verified Benchmarks

| Device | SoC | RAM | Android | Best Backend | Prompt (`pp512`) | Generation (`tg128`) | Temp After | Contributor |
| :--- | :--- | ---: | :--- | :--- | ---: | ---: | ---: | :--- |
| **OnePlus 15R** | Snapdragon 8 Gen 5 (`SM8845`) | 12 GB | 16 | **Hexagon `HTP0` (v81)** | **6,094.8 tok/s** | **36.55 tok/s** | 29.9 °C | [@RajithSundar](https://github.com/RajithSundar) |
| OnePlus 15R *(GPU baseline)* | Snapdragon 8 Gen 5 (`SM8845`) | 12 GB | 16 | Adreno 829 (`OpenCL`) | 798.2 tok/s | 14.62 tok/s | 29.9 °C | [@RajithSundar](https://github.com/RajithSundar) |
| OnePlus 15R *(CPU baseline)* | Snapdragon 8 Gen 5 (`SM8845`) | 12 GB | 16 | Oryon CPU (8 threads) | 547.8 tok/s | 14.81 tok/s | 28.6 °C | [@RajithSundar](https://github.com/RajithSundar) |

---

## Most Wanted Devices (Claim First Verification!)

Own one of these phones? Run `npx tetherlm@latest bench` and be the first contributor credited for that device:

| Target Device | SoC | Expected Best Backend | Status |
| :--- | :--- | :--- | :--- |
| **Samsung Galaxy S25 / S25 Ultra** | Snapdragon 8 Elite | Hexagon `HTP0` | `Wanted — Open PR!` |
| **Samsung Galaxy S24 / S24 Ultra** | Snapdragon 8 Gen 3 / Exynos 2400 | Hexagon `HTP0` / `GPUOpenCL` | `Wanted — Open PR!` |
| **Samsung Galaxy S23 / S23 Ultra** | Snapdragon 8 Gen 2 | Hexagon `HTP0` | `Wanted — Open PR!` |
| **OnePlus 13** | Snapdragon 8 Elite | Hexagon `HTP0` | `Wanted — Open PR!` |
| **OnePlus 12 / 12R** | Snapdragon 8 Gen 3 / 8 Gen 2 | Hexagon `HTP0` | `Wanted — Open PR!` |
| **Google Pixel 9 / 9 Pro / 10 Pro** | Google Tensor G4 / G5 | `GPUOpenCL` / `CPU` (`i8mm`) | `Wanted — Open PR!` |
| **Google Pixel 8 / 8 Pro** | Google Tensor G3 | `GPUOpenCL` / `CPU` (`i8mm`) | `Wanted — Open PR!` |
| **Xiaomi 14 / 15** | Snapdragon 8 Gen 3 / 8 Elite | Hexagon `HTP0` | `Wanted — Open PR!` |
| **Nothing Phone (2) / (3)** | Snapdragon 8+ Gen 1 / 8s Gen 3 | Hexagon `HTP0` / `GPUOpenCL` | `Wanted — Open PR!` |

---

## Memory & Model Recommendations by Phone Tier

| Phone RAM | Recommended Default Model (`Q4_0`) | Expected Free RAM Headroom |
| :--- | :--- | :--- |
| **12 GB – 16 GB+** | `gemma-4-E2B-it-Q4_0.gguf` *(default)* or `Qwen3.5-4B-Q4_0.gguf` | ~3.0 – 7.0 GB free |
| **8 GB** | `Qwen3.5-2B-Q4_0.gguf` or `gemma-3-1b-it-Q4_0.gguf` | ~2.0 – 2.8 GB free |
| **6 GB** | `gemma-3-1b-it-Q4_0.gguf` | ~1.2 – 1.8 GB free |
