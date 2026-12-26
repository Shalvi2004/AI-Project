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

const nameKeys = new Set(["player", "batter", "bowler", "batters"]);

const numberTokens = (value: unknown, key?: string): number[] => {
  if (key && nameKeys.has(key)) return [];
  if (typeof value === "number" && Number.isFinite(value)) return [value];
  if (typeof value === "string") {
    return [...value.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) =>
      Number(match[0]),
    );
  }
  if (Array.isArray(value)) return value.flatMap((item) => numberTokens(item));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([childKey, child]) =>
      numberTokens(child, childKey),
    );
  }
  return [];
};

const nameValues = (value: unknown, key?: string): string[] => {
  if (key && nameKeys.has(key)) {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === "string");
    }
    return [];
  }
  if (Array.isArray(value)) return value.flatMap((item) => nameValues(item));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([childKey, child]) =>
      nameValues(child, childKey),
    );
  }
  return [];
};

export const verifyAnswerNumbers = (
  answer: string,
  result: unknown,
): boolean => {
  const resultNumbers = new Set(numberTokens(result));
  const answerWithoutNames = nameValues(result)
    .filter(Boolean)
    .sort((left, right) => right.length - left.length)
    .reduce(
      (text, name) =>
        text.replace(
          new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"),
          "",
        ),
      answer,
    );
  return [...answerWithoutNames.matchAll(/-?\d+(?:\.\d+)?/g)].every((match) =>
    resultNumbers.has(Number(match[0])),
  );
};
