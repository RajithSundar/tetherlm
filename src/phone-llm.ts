export interface PhoneChatResponse {
  content: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
}

const SIGNAL_LINE_REGEX =
  /\b(ERROR|FATAL|CRIT|CRITICAL|WARN|WARNING|Exception|Traceback|AssertionError|TypeError|ValueError|KeyError|ReferenceError|SyntaxError|Segfault|PANIC|FAIL|FAILED|HTTP 4\d\d|HTTP 5\d\d|ECONNREFUSED|ETIMEDOUT)\b/i;

/**
 * Deterministic noise-collapsing pre-filter for huge build/test/prod logs.
 * Preserves 100% of error/warning/traceback signals (plus ±1 context line)
 * while collapsing repetitive routine INFO/DEBUG healthchecks into a count.
 */
export function prefilterLog(rawLog: string): {
  filtered: string;
  totalLines: number;
  keptLines: number;
  collapsedLines: number;
} {
  const lines = rawLog.split(/\r?\n/);
  if (lines.length <= 60) {
    return {
      filtered: rawLog,
      totalLines: lines.length,
      keptLines: lines.length,
      collapsedLines: 0,
    };
  }

  const keepIndices = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (SIGNAL_LINE_REGEX.test(lines[i])) {
      keepIndices.add(i);
      if (i > 0) keepIndices.add(i - 1);
      if (i + 1 < lines.length) keepIndices.add(i + 1);
    }
  }

  // Fallback: if zero error keywords matched, keep first 20 + last 40 lines
  if (keepIndices.size === 0) {
    for (let i = 0; i < Math.min(20, lines.length); i++) keepIndices.add(i);
    for (let i = Math.max(0, lines.length - 40); i < lines.length; i++) keepIndices.add(i);
  }

  const kept: string[] = [];
  for (const idx of [...keepIndices].sort((a, b) => a - b)) {
    kept.push(`L${idx + 1}: ${lines[idx]}`);
  }

  const collapsedLines = Math.max(0, lines.length - keepIndices.size);
  const header = `[${collapsedLines} of ${lines.length} routine lines collapsed]\n`;
  return {
    filtered: header + kept.join("\n"),
    totalLines: lines.length,
    keptLines: keepIndices.size,
    collapsedLines,
  };
}

export class PhoneLlmClient {
  private readonly baseUrl: string;

  constructor(port = 8080) {
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  async countTokens(text: string): Promise<number> {
    try {
      const res = await fetch(`${this.baseUrl}/tokenize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        const data = (await res.json()) as { tokens?: number[] };
        if (Array.isArray(data.tokens)) return data.tokens.length;
      }
    } catch {
      // Fallback heuristic if /tokenize unavailable
    }
    return Math.ceil(text.length / 4);
  }

  async chat(
    systemPrompt: string,
    userPrompt: string,
    maxTokens = 350
  ): Promise<PhoneChatResponse> {
    const t0 = performance.now();
    const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "tetherlm-local",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: maxTokens,
        // Critical for Gemma 4 / Qwen 3.5 thinking models: disable thinking for fast structured tool calls
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Phone LLM HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const latencyMs = Math.round(performance.now() - t0);
    const msg = data.choices?.[0]?.message;
    const content = (msg?.content ?? msg?.reasoning_content ?? "").trim();

    return {
      content,
      promptTokens: data.usage?.prompt_tokens ?? 0,
      completionTokens: data.usage?.completion_tokens ?? 0,
      latencyMs,
    };
  }
}
