import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DENIED_DIR_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".gcloud",
  ".azure",
  ".docker",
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
  "credentials",
  "credentials.json",
  "service-account.json",
  "shadow",
  "passwd",
]);

const DENIED_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]);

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

  // Expand leading ~ just to reject home-dir escape attempts clearly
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

  // Must be equal to root or strictly inside root
  const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  if (normTarget !== normRoot && !normTarget.startsWith(rootWithSep)) {
    throw new SandboxError(
      `Path escapes workspace root (${rootResolved}): ${targetPath}`
    );
  }

  // Check system home denylist dirs even if workspaceRoot itself is ~
  const homeNorm = normalizeForCompare(os.homedir());
  for (const seg of DENIED_DIR_SEGMENTS) {
    const deniedAbs = normalizeForCompare(path.join(homeNorm, seg));
    if (normTarget === deniedAbs || normTarget.startsWith(deniedAbs + path.sep)) {
      throw new SandboxError(`Access denied to sensitive directory (${seg}): ${targetPath}`);
    }
  }

  // Check path segments, filename, and extension denylist anywhere in path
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
