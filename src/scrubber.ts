export interface ScrubResult {
  scrubbed: string;
  counts: Record<string, number>;
  totalRedacted: number;
}

interface SecretRule {
  name: string;
  pattern: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  {
    name: "PRIVATE_KEY",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { name: "AWS_KEY", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "STRIPE_KEY", pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { name: "GITHUB_TOKEN", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: "GOOGLE_API_KEY", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "OPENAI_KEY", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  {
    name: "JWT",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    name: "DB_URI",
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'`<>]+/gi,
  },
  {
    name: "EMAIL",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    name: "PRIVATE_IP",
    pattern: /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g,
  },
];

// Detects key=value or "key": "value" where the value has high Shannon entropy
const ASSIGNMENT_PATTERN =
  /((?:api[_-]?key|secret|password|passwd|token|auth[_-]?token|access[_-]?key)\s*[:=]\s*["']?)([A-Za-z0-9/+=._-]{16,})(["']?)/gi;

export function shannonEntropy(str: string): number {
  if (!str.length) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Deterministic regex + Shannon-entropy scrubber.
 * Used at Stage 1 (before phone LLM) AND Stage 2 (egress scan before returning to cloud).
 */
export function scrubText(input: string): ScrubResult {
  const counts: Record<string, number> = {};
  let out = input;

  for (const rule of SECRET_RULES) {
    let matches = 0;
    out = out.replace(rule.pattern, () => {
      matches++;
      return `<REDACTED_${rule.name}>`;
    });
    if (matches > 0) {
      counts[rule.name] = (counts[rule.name] ?? 0) + matches;
    }
  }

  let highEntropyCount = 0;
  out = out.replace(ASSIGNMENT_PATTERN, (full, prefix: string, value: string, suffix: string) => {
    if (value.startsWith("<REDACTED_")) return full;
    if (shannonEntropy(value) >= 3.5) {
      highEntropyCount++;
      return `${prefix}<REDACTED_HIGH_ENTROPY>${suffix}`;
    }
    return full;
  });
  if (highEntropyCount > 0) {
    counts["HIGH_ENTROPY_SECRET"] = highEntropyCount;
  }

  const totalRedacted = Object.values(counts).reduce((a, b) => a + b, 0);
  return { scrubbed: out, counts, totalRedacted };
}

export function countSecrets(input: string): Record<string, number> {
  return scrubText(input).counts;
}
