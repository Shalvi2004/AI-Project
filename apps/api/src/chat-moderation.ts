import { z } from "zod";
import type { LLMProvider } from "./llm-provider.js";

const defaultBlocklist = [
  "fuck",
  "fuck you",
  "fuck off",
  "shit",
  "bitch",
  "asshole",
  "bastard",
  "cunt",
  "dickhead",
  "pussy",
  "whore",
  "slut",
  "nigger",
  "faggot",
  "motherfucker",
  "idiot",
  "moron",
  "stupid",
  "retard",
  "rape",
  "rapist",
  "kill yourself",
  "go die",
  "i will kill you",
  "i will hurt you",
  "ill kill you",
  "i am going to kill you",
  "rape you",
  "send nudes",
  "madarchod",
  "behenchod",
  "bhenchod",
  "chutiya",
  "gandu",
  "harami",
  "randi",
  "bhosdike",
  "bhosdi",
  "gaand",
  "bsdk",
  "lodu",
  "lund",
  "chodu",
  "lavde",
  "गधा",
  "गाली",
  "चूतिया",
  "मादरचोद",
  "बहनचोद",
  "हरामी",
  "रंडी",
  "भोसड़ी",
  "मार दूंगा",
  "मार दूँगा",
  "जान से मार",
];
const cricketAllowlist = new Set([
  "well played",
  "nice shot",
  "good bowling",
  "what a catch",
  "great innings",
  "go team",
  "beautiful cover drive",
]);

const foldText = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[@]/g, "a")
    .replace(/[0]/g, "o")
    .replace(/[13]/g, (character) => (character === "1" ? "i" : "e"))
    .replace(/[$]/g, "s")
    .replace(/(.)\1{1,}/gu, "$1");

const normalize = (text: string): string =>
  foldText(text).replace(/[^\p{L}\p{N}]+/gu, "");

const readBlocklist = (): string[] => {
  const configured = process.env.CHAT_MODERATION_BLOCKLIST?.split(",")
    .map((term) => term.trim())
    .filter(Boolean);
  return [...defaultBlocklist, ...(configured ?? [])]
    .map(normalize)
    .filter((term) => term.length >= 3);
};

const moderationResultSchema = z
  .object({
    abusive: z.boolean(),
    category: z.string().max(80),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export const CHAT_MODERATION_TIMEOUT_MS = 2000;

export interface ModerationEvent {
  userId: string;
  decision: "allowed" | "blocked";
  layer: "keyword" | "llm" | "heuristic";
  provider: string;
  preview: string;
}

export interface ModerationEventWriter {
  recordDecision(event: ModerationEvent): Promise<void>;
}

export interface ModerationResult {
  abusive: boolean;
  reason: string;
  layer: ModerationEvent["layer"];
  provider: string;
  skipped: boolean;
}

let llmAvailable = false;
let configuredProvider = "unavailable";
let lastLlmSuccessAt: string | null = null;
let blockedCount = 0;
let skippedCheckCount = 0;

export const configureModerationLayer = (
  available: boolean,
  provider: string,
): void => {
  llmAvailable = available;
  configuredProvider = provider;
};

export const assertModerationProviderAllowed = (
  environment: string | undefined,
  provider: string,
): void => {
  if (environment === "production" && provider === "mock") {
    throw new Error(
      "The mock moderation provider cannot be used in production",
    );
  }
};

export const getModerationMetrics = () => ({
  layerAvailability: { keyword: true, llm: llmAvailable },
  llmProvider: configuredProvider,
  lastLlmSuccessAt,
  blockedCount,
  skippedCheckCount,
});

const hasKeywordHit = (text: string): boolean => {
  const normalized = normalize(text);
  const folded = foldText(text);
  const allowlisted = [...cricketAllowlist].some(
    (phrase) => normalize(phrase) === normalized,
  );
  if (allowlisted) return false;
  return readBlocklist().some((term) => {
    const obfuscatedTerm = term
      .split("")
      .map((character) => character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^\\p{L}\\p{N}]*");
    return new RegExp(
      `(?<![\\p{L}\\p{N}])${obfuscatedTerm}(?![\\p{L}\\p{N}])`,
      "u",
    ).test(folded);
  });
};

const shouldBlockOnHeuristics = (text: string): boolean => {
  const normalized = normalize(text);
  const targetedAbuse =
    /\b(?:you|u|ur|your)\b/i.test(text) &&
    /(?:idiot|moron|stupid|loser|trash|shut\s*up)/i.test(normalized);
  const repeatedInsult = /(?:idiot|moron|stupid|loser|trash){2,}/i.test(
    normalized,
  );
  const symbolSpam =
    (text.match(/[!@#$%^&*()[\]{};:'",.?/\\|_+=~-]/g) ?? []).length >= 12;
  return targetedAbuse || repeatedInsult || symbolSpam;
};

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

const recordDecision = async (
  result: ModerationResult,
  text: string,
  userId: string,
  eventWriter?: ModerationEventWriter,
): Promise<void> => {
  if (result.abusive) blockedCount += 1;
  if (result.skipped) skippedCheckCount += 1;
  const event: ModerationEvent = {
    userId,
    decision: result.abusive ? "blocked" : "allowed",
    layer: result.layer,
    provider: result.provider,
    preview: [...text].slice(0, 80).join(""),
  };
  console.info("Chat moderation decision", event);
  await eventWriter?.recordDecision(event);
};

export const moderateMessage = async (
  text: string,
  provider: LLMProvider | undefined,
  options: {
    userId: string;
    eventWriter?: ModerationEventWriter;
    providerName?: string;
    timeoutMs?: number;
  },
): Promise<ModerationResult> => {
  const providerName = options.providerName ?? configuredProvider;
  if (hasKeywordHit(text)) {
    const result: ModerationResult = {
      abusive: true,
      reason: "Message contains language that violates chat guidelines.",
      layer: "keyword",
      provider: "skipped",
      skipped: true,
    };
    await recordDecision(result, text, options.userId, options.eventWriter);
    return result;
  }

  if (!provider) {
    const blocked = shouldBlockOnHeuristics(text);
    const result: ModerationResult = {
      abusive: blocked,
      reason: blocked
        ? "Message appears to violate chat guidelines."
        : "Message could not be checked by the AI service.",
      layer: blocked ? "heuristic" : "llm",
      provider: "skipped",
      skipped: true,
    };
    await recordDecision(result, text, options.userId, options.eventWriter);
    return result;
  }

  try {
    const response = await classifyWithTimeout(
      provider,
      text,
      options.timeoutMs ?? CHAT_MODERATION_TIMEOUT_MS,
    );
    const parsed = moderationResultSchema.safeParse(JSON.parse(response));
    if (!parsed.success) {
      throw new Error("LLM returned an invalid moderation classification");
    }
    if (providerName !== "mock") {
      lastLlmSuccessAt = new Date().toISOString();
    }
    const blocked = parsed.data.abusive && parsed.data.confidence >= 0.6;
    const result: ModerationResult = {
      abusive: blocked,
      reason: blocked
        ? `Message violates chat guidelines (${parsed.data.category}).`
        : "",
      layer: "llm",
      provider: providerName,
      skipped: false,
    };
    await recordDecision(result, text, options.userId, options.eventWriter);
    return result;
  } catch (error) {
    console.warn("Chat moderation AI check skipped", {
      provider: providerName,
      error: error instanceof Error ? error.message : "unknown error",
    });
    const blocked = shouldBlockOnHeuristics(text);
    const result: ModerationResult = {
      abusive: blocked,
      reason: blocked ? "Message appears to violate chat guidelines." : "",
      layer: blocked ? "heuristic" : "llm",
      provider: "skipped",
      skipped: true,
    };
    await recordDecision(result, text, options.userId, options.eventWriter);
    return result;
  }
};
