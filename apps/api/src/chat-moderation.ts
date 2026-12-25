import { z } from "zod";
import { isLLMUnavailableError } from "./llm-request-coordinator.js";
import type { LLMProvider } from "./llm-provider.js";

const prohibitedTerms = [
  "fuck",
  "shit",
  "bitch",
  "asshole",
  "bastard",
  "cunt",
  "idiot",
  "moron",
];
const prohibitedTermPattern = new RegExp(
  `\\b(?:${prohibitedTerms.join("|")})\\b|\\b(?:kill yourself|go die)\\b`,
  "i",
);

export const CHAT_MODERATION_TIMEOUT_MS = 2000;

const moderationResultSchema = z
  .object({ abusive: z.boolean(), reason: z.string() })
  .strict();

export interface ModerationResult {
  abusive: boolean;
  reason: string;
}

export const keywordModeration = (text: string): ModerationResult => ({
  abusive: prohibitedTermPattern.test(text.normalize("NFKC")),
  reason: "Message contains prohibited language.",
});

const classifyWithTimeout = async (
  provider: LLMProvider,
  text: string,
  timeoutMs: number,
): Promise<string> => {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      provider.classify(text, controller.signal, "moderation"),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error("Chat moderation timed out"));
        }, timeoutMs);
        timeout.unref();
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

export const moderateChatMessage = async (
  text: string,
  provider: LLMProvider,
  timeoutMs = CHAT_MODERATION_TIMEOUT_MS,
): Promise<ModerationResult> => {
  const keywordResult = keywordModeration(text);
  if (keywordResult.abusive) return keywordResult;

  try {
    const response = await classifyWithTimeout(provider, text, timeoutMs);
    const parsed = moderationResultSchema.safeParse(JSON.parse(response));
    if (!parsed.success) {
      throw new Error("LLM returned an invalid moderation classification");
    }
    return parsed.data;
  } catch (error) {
    if (!isLLMUnavailableError(error)) {
      console.error("Chat moderation failed; using keyword filter", error);
    }
    return keywordResult;
  }
};
