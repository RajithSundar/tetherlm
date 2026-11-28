# Contributing to TetherLM

Thanks for helping turn pocket smartphones into fast, private NPU sidecars for developers!

## Development Setup

```bash
git clone https://github.com/RajithSundar/tetherlm.git
cd tetherlm
npm install
npm test
```

## Important Rules for Contributors

1. **Zero Real or Static Secret Literals in Tests:**
   - When adding unit tests for `src/scrubber.ts`, **always** construct synthetic tokens dynamically at runtime (e.g., `"sk_" + "live_" + "..."`) so GitHub Push Protection and static secret scanners are never tripped by test fixtures.
2. **Keep Dependencies Minimal:**
   - TetherLM intentionally ships with only `@modelcontextprotocol/sdk` and `zod` at runtime so `npx tetherlm` installs in seconds with zero native-addon build failures across Windows, macOS, and Linux.
3. **Cross-Vendor Android Compatibility:**
   - Do not assume every user has a Qualcomm Hexagon NPU (`HTP0`). Always preserve graceful fallback to `GPUOpenCL` (Adreno / Mali) and `CPU` (`arm64-v8a`).
4. **Contributor License Agreement:**
   - By submitting a pull request, you agree to the terms in [CLA.md](./CLA.md).

## Submitting Phone Benchmarks

Have an Android phone connected via USB? Run:

```bash
npx tetherlm init --install
npx tetherlm bench
```

And submit the generated Markdown table using the **Phone Hardware Benchmark** issue template!
