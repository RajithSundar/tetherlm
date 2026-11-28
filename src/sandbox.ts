import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DENIED_DIR_SEGMENTS = new Set([
  ".git",
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".gcloud",
  ".azure",
  ".docker",
  ".password-store",
]);

const DENIED_FILENAMES = new Set([
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "authorized_keys",
  "known_hosts",
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".git-credentials",
  "credentials",
  "credentials.json",
  "service-account.json",
  "shadow",
  "passwd",
  "master.key",
]);

const DENIED_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
  ".der",
]);

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxError";
  }
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Strictly validates that `targetPath` resides inside `workspaceRoot`,
 * resolves symlinks to prevent escapes, and blocks sensitive system/secret files.
 */
export function assertSandboxedPath(targetPath: string, workspaceRoot: string): string {
  if (!targetPath || typeof targetPath !== "string") {
    throw new SandboxError("Empty or invalid file path.");
  }

  if (targetPath.includes("\0")) {
    throw new SandboxError("Null byte in path is not allowed.");
  }

  if (targetPath.startsWith("~")) {
    throw new SandboxError(`Blocked home-directory path: ${targetPath}`);
  }

  const rootResolved = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(rootResolved, targetPath);

  const realCandidate = fs.existsSync(candidate) ? fs.realpathSync(candidate) : candidate;

  const normRoot = normalizeForCompare(rootResolved);
  const normTarget = normalizeForCompare(realCandidate);

  const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  if (normTarget !== normRoot && !normTarget.startsWith(rootWithSep)) {
    throw new SandboxError(`Path escapes workspace root (${rootResolved}): ${targetPath}`);
  }

  const homeNorm = normalizeForCompare(os.homedir());
  for (const seg of DENIED_DIR_SEGMENTS) {
    const deniedAbs = normalizeForCompare(path.join(homeNorm, seg));
    if (normTarget === deniedAbs || normTarget.startsWith(deniedAbs + path.sep)) {
      throw new SandboxError(`Access denied to sensitive directory (${seg}): ${targetPath}`);
    }
  }

  const parts = realCandidate.split(path.sep).map((s) => s.toLowerCase());
  for (const part of parts) {
    if (DENIED_DIR_SEGMENTS.has(part)) {
      throw new SandboxError(`Access denied to sensitive directory segment '${part}': ${targetPath}`);
    }
  }

  const base = path.basename(realCandidate).toLowerCase();
  if (DENIED_FILENAMES.has(base)) {
    throw new SandboxError(`Access denied to sensitive file '${base}': ${targetPath}`);
  }

  const ext = path.extname(base);
  if (DENIED_EXTENSIONS.has(ext)) {
    throw new SandboxError(`Access denied to key/certificate file ('${ext}'): ${targetPath}`);
  }

  return realCandidate;
}

/**
 * Safely reads a UTF-8 text file inside the workspace sandbox, rejecting
 * directories, binary files, and oversized payloads (or tail-reading large logs).
 */
export function readSandboxedTextFile(
  targetPath: string,
  workspaceRoot: string,
  options: { maxBytes?: number; tailIfLarger?: boolean } = {}
): { safePath: string; content: string; truncatedBytes: number } {
  const safePath = assertSandboxedPath(targetPath, workspaceRoot);
  if (!fs.existsSync(safePath)) {
    throw new SandboxError(`File not found: ${targetPath}`);
  }

  const stat = fs.statSync(safePath);
  if (!stat.isFile()) {
    throw new SandboxError(`Path is not a regular file: ${targetPath}`);
  }

  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024; // 2 MB default
  let buf: Buffer;
  let truncatedBytes = 0;

  if (stat.size > maxBytes) {
    if (!options.tailIfLarger) {
      throw new SandboxError(
        `File exceeds size limit (${(stat.size / 1048576).toFixed(1)} MB > ${(maxBytes / 1048576).toFixed(1)} MB): ${targetPath}`
      );
    }
    const fd = fs.openSync(safePath, "r");
    try {
      buf = Buffer.alloc(maxBytes);
      const offset = stat.size - maxBytes;
      fs.readSync(fd, buf, 0, maxBytes, offset);
      truncatedBytes = offset;
    } finally {
      fs.closeSync(fd);
    }
  } else {
    buf = fs.readFileSync(safePath);
  }

  // Binary file check: inspect first 4096 bytes for NUL byte
  const probeLen = Math.min(buf.length, 4096);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) {
      throw new SandboxError(`Binary files are not supported: ${targetPath}`);
    }
  }

  return {
    safePath,
    content: buf.toString("utf-8"),
    truncatedBytes,
  };
}
