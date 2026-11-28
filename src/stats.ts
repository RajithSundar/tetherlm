import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface RecentCall {
  ts: string;
  tool: string;
  inputTokens: number;
  outputTokens: number;
  savedTokens: number;
  secretsBlocked: number;
  latencyMs: number;
}

export interface PersistentStats {
  totalCalls: number;
  totalCloudTokensSaved: number;
  totalRawInputTokens: number;
  totalCloudTokensSent: number;
  totalSecretsBlocked: number;
  lastDeviceModel: string | null;
  lastBackend: string;
  lastUpdated: string;
  recentCalls: RecentCall[];
}

const STATS_DIR = path.join(os.homedir(), ".tetherlm");
export const STATS_FILE = path.join(STATS_DIR, "stats.json");

export function defaultStats(): PersistentStats {
  return {
    totalCalls: 0,
    totalCloudTokensSaved: 0,
    totalRawInputTokens: 0,
    totalCloudTokensSent: 0,
    totalSecretsBlocked: 0,
    lastDeviceModel: null,
    lastBackend: "HTP0",
    lastUpdated: new Date().toISOString(),
    recentCalls: [],
  };
}

export function loadStats(): PersistentStats {
  try {
    if (!fs.existsSync(STATS_FILE)) return defaultStats();
    const raw = fs.readFileSync(STATS_FILE, "utf-8");
    return { ...defaultStats(), ...JSON.parse(raw) };
  } catch {
    return defaultStats();
  }
}

export function recordCall(
  entry: Omit<RecentCall, "ts">,
  meta?: { deviceModel?: string | null; backend?: string }
): PersistentStats {
  const stats = loadStats();
  stats.totalCalls += 1;
  stats.totalRawInputTokens += entry.inputTokens;
  stats.totalCloudTokensSent += entry.outputTokens;
  stats.totalCloudTokensSaved += Math.max(0, entry.savedTokens);
  stats.totalSecretsBlocked += entry.secretsBlocked;
  if (meta?.deviceModel !== undefined) stats.lastDeviceModel = meta.deviceModel;
  if (meta?.backend) stats.lastBackend = meta.backend;
  stats.lastUpdated = new Date().toISOString();
  stats.recentCalls.unshift({ ts: stats.lastUpdated, ...entry });
  stats.recentCalls = stats.recentCalls.slice(0, 12);

  try {
    fs.mkdirSync(STATS_DIR, { recursive: true });
    fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2), "utf-8");
  } catch {
    // Non-fatal if stats dir is read-only
  }
  return stats;
}

export function estimateSavingsUsd(tokensSaved: number): { sonnetUsd: number; opusUsd: number } {
  return {
    sonnetUsd: Number(((tokensSaved / 1_000_000) * 3.0).toFixed(4)),
    opusUsd: Number(((tokensSaved / 1_000_000) * 15.0).toFixed(4)),
  };
}
