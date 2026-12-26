import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertModerationProviderAllowed,
  moderateMessage,
} from "./chat-moderation.js";
import { MockProvider } from "./llm-provider.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("chat moderation configuration", () => {
  it("refuses the mock provider in production", () => {
    expect(() => assertModerationProviderAllowed("production", "mock")).toThrow(
      "The mock moderation provider cannot be used in production",
    );
    expect(() =>
      assertModerationProviderAllowed("production", "gemini"),
    ).not.toThrow();
  });

  it("adds configured normalized blocklist terms", async () => {
    vi.stubEnv("CHAT_MODERATION_BLOCKLIST", "custom abuse");
    const classify = vi.fn();
    const provider = new MockProvider();
    provider.classify = classify;

    const result = await moderateMessage("c.u.s.t.o.m.a.b.u.s.e", provider, {
      userId: "test-user",
    });

    expect(result).toMatchObject({
      abusive: true,
      layer: "keyword",
      provider: "skipped",
    });
    expect(classify).not.toHaveBeenCalled();
  });
});
