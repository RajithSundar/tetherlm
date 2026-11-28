export interface ScrubResult {
  scrubbed: string;
  counts: Record<string, number>;
  totalRedacted: number;
}

interface SecretRule {
  name: string;
  pattern: RegExp;
  numbered?: boolean;
}

const SECRET_RULES: SecretRule[] = [
  {
    name: "PRIVATE_KEY",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { name: "AWS_KEY", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "ANTHROPIC_KEY", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: "STRIPE_KEY", pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { name: "GITHUB_TOKEN", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: "GITHUB_PAT", pattern: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
  { name: "HF_TOKEN", pattern: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { name: "NPM_TOKEN", pattern: /\bnpm_[A-Za-z0-9]{30,}\b/g },
  { name: "SLACK_TOKEN", pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g },
  { name: "GOOGLE_API_KEY", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: "OPENAI_KEY", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  {
    name: "JWT",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    name: "BEARER_TOKEN",
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}\b/gi,
  },
  {
    name: "DB_URI",
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^\s"'`<>]+/gi,
  },
  {
    name: "BASIC_AUTH_URL",
    pattern: /\bhttps?:\/\/[^/\s:@]+:[^/\s@]+@[^\s"'`<>]+/gi,
  },
  {
    name: "EMAIL",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    numbered: true,
  },
  {
    name: "PRIVATE_IP",
    pattern: /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g,
    numbered: true,
  },
];

// Detects key=value or "key": "value" where the value has high Shannon entropy
const ASSIGNMENT_PATTERN =
  /((?:api[_-]?key|secret|secret[_-]?key|client[_-]?secret|password|passwd|pwd|token|auth[_-]?token|access[_-]?key|private[_-]?key)\s*[:=]\s*["']?)([A-Za-z0-9/+=._!@#$%^&*-]{14,})(["']?)/gi;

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
 * Two-stage deterministic regex + Shannon-entropy scrubber.
 * Uses consistent per-call entity numbering for emails/IPs (<REDACTED_EMAIL_1>)
 * so the local LLM retains relational context (User 1 vs User 2) with zero PII exposure.
 */
export function scrubText(input: string): ScrubResult {
  const counts: Record<string, number> = {};
  let out = input;

  for (const rule of SECRET_RULES) {
    let matches = 0;
    const seenMap = new Map<string, number>();

    if (rule.name === "BEARER_TOKEN") {
      out = out.replace(rule.pattern, (full, prefix: string) => {
        if (full.includes("<REDACTED_")) return full;
        matches++;
        return `${prefix}<REDACTED_BEARER_TOKEN>`;
      });
    } else {
      out = out.replace(rule.pattern, (match) => {
        if (match.startsWith("<REDACTED_")) return match;
        matches++;
        if (rule.numbered) {
          let id = seenMap.get(match);
          if (!id) {
            id = seenMap.size + 1;
            seenMap.set(match, id);
          }
          return `<REDACTED_${rule.name}_${id}>`;
        }
        return `<REDACTED_${rule.name}>`;
      });
    }

    if (matches > 0) {
      counts[rule.name] = (counts[rule.name] ?? 0) + matches;
    }
  }

  let highEntropyCount = 0;
  out = out.replace(ASSIGNMENT_PATTERN, (full, prefix: string, value: string, suffix: string) => {
    if (value.includes("REDACTED_")) return full;
    if (shannonEntropy(value) >= 3.45) {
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
