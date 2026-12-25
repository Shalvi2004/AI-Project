import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLLMProvider,
  GeminiProvider,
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
