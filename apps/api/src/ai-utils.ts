import type { LLMProvider, LLMRequestPriority } from "./llm-provider.js";

export const generateWithTimeout = async (
  provider: LLMProvider,
  systemPrompt: string,
  input: string,
  timeoutMs: number,
  outputFormat: "json" | "text" = "json",
  priority: LLMRequestPriority = "ask",
): Promise<string> => {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      provider.generate(
        systemPrompt,
        input,
        controller.signal,
        outputFormat,
        priority,
      ),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error("LLM request timed out"));
        }, timeoutMs);
        timeout.unref();
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

const numberTokens = (value: unknown): number[] => {
  if (typeof value === "number" && Number.isFinite(value)) return [value];
  if (typeof value === "string") {
    return [...value.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) =>
      Number(match[0]),
    );
  }
  if (Array.isArray(value)) return value.flatMap(numberTokens);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(numberTokens);
  }
  return [];
};

export const verifyAnswerNumbers = (
  answer: string,
  result: unknown,
): boolean => {
  const resultNumbers = new Set(numberTokens(result));
  return [...answer.matchAll(/-?\d+(?:\.\d+)?/g)].every((match) =>
    resultNumbers.has(Number(match[0])),
  );
};
