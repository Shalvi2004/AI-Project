import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLLMProvider,
  GeminiProvider,
  LLMProviderError,
  GroqProvider,
} from "./llm-provider.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createLLMProvider", () => {
  it("accepts the provider-specific Gemini key", () => {
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    vi.stubEnv("LLM_API_KEY", "");

    expect(createLLMProvider("gemini")).toBeInstanceOf(GeminiProvider);
  });

  it("accepts the provider-specific Groq key", () => {
    vi.stubEnv("GROQ_API_KEY", "groq-test-key");
    vi.stubEnv("LLM_API_KEY", "");

    expect(createLLMProvider("groq")).toBeInstanceOf(GroqProvider);
  });

  it("retains support for the shared LLM key", () => {
    vi.stubEnv("LLM_API_KEY", "shared-test-key");

    expect(createLLMProvider("gemini")).toBeInstanceOf(GeminiProvider);
  });
});

describe("provider rate-limit errors", () => {
  it("preserves Retry-After from a provider 429 response", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "30" },
      }),
    );
    vi.stubGlobal("fetch", fetch);

    const provider = new GeminiProvider("gemini-test-key");
    await expect(
      provider.generate("prompt", "input", new AbortController().signal),
    ).rejects.toMatchObject<Partial<LLMProviderError>>({
      providerName: "Gemini",
      status: 429,
      retryAfterMs: 30_000,
    });
  });
});
