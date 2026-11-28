# Security Policy & Threat Model

## Threat Model

**TetherLM** acts as a local privacy and token-compression firewall between a developer's workspace and cloud-hosted coding agents.

### What TetherLM Protects Against
1. **Accidental Secret & PII Exfiltration to Cloud LLMs:**
   - **Stage-1 Ingress Scrubber:** Deterministic regex + Shannon-entropy masking strips AWS keys, Anthropic/OpenAI/Google/GitHub/HuggingFace/npm/Slack tokens, Stripe keys, PEM private keys, JWTs, Bearer headers, DB connection URIs, Basic-Auth URLs, emails, and private IPs *before* text is sent over USB to the local phone model.
   - **Stage-2 Egress Scrubber:** Every response returned by the phone model is re-scanned before being handed back over MCP stdio to the cloud agent.
   - **Pre-Commit Secret Auditing (`private_diff`):** Flags uncommitted secrets in `git diff` before they reach `git commit` or cloud code-review prompts.
2. **Arbitrary File Read via Prompt Injection:**
   - **Workspace Root Sandboxing:** All file paths are canonicalized via `fs.realpathSync` (defeating `../` traversal and symlink escapes) and must reside strictly inside `--root` (`workspaceRoot`).
   - **Hardcoded Denylist:** Access to `.git`, `.ssh`, `.aws`, `.gnupg`, `.kube`, `.gcloud`, `.docker`, `.npmrc`, `.netrc`, `.git-credentials`, `id_rsa`, `id_ed25519`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, and `*.kdbx` is unconditionally blocked even inside the workspace.
   - **Binary & Size Guards:** Rejects binary files and enforces strict byte caps (with safe tail-reading for large log files).
3. **Indirect Prompt Injection in Logs & Code:**
   - External log/code payloads are wrapped inside `<untrusted_data>` delimiters with explicit system instructions and closing-tag escaping.
4. **Network Exposure:**
   - `llama-server` binds exclusively to `127.0.0.1` inside the Android shell and is tunneled point-to-point over USB-C via `adb forward`—zero LAN or internet ports are opened on your phone.

### Limitations & Defense-in-Depth
- Pattern + entropy scrubbing catches standard structured credentials and high-entropy secrets, but cannot mathematically guarantee detection of low-entropy human-chosen passwords written in plain English prose (e.g., `my password is correct horse battery`). Keep sensitive secrets in `.env` or secret managers rather than source comments.
- ADB USB debugging grants the host PC `shell`-level access to your phone while plugged in. Only authorize trusted development machines.

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities (such as sandbox escapes or command-injection vectors). Instead, report vulnerabilities privately via [GitHub Security Advisories](https://github.com/RajithSundar/tetherlm/security/advisories/new) so we can issue a fix before disclosure.
