import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentaryService } from "./commentary-service.js";
import {
  isLLMUnavailableError,
  LLMCircuitOpenError,
  LLMRequestCoordinator,
  readLLMMaxCallsPerMinute,
} from "./llm-request-coordinator.js";
import { LLMProviderError, type LLMProvider } from "./llm-provider.js";
import type { ScorecardBall } from "./scorecard-service.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const signal = () => new AbortController().signal;

const ball: ScorecardBall = {
  seq: 7,
  innings: 1,
  over: 1,
  ball_in_over: 1,
  batter: "Batter A",
  bowler: "Bowler A",
  runs_bat: 4,
  extra_type: null,
  extra_runs: 0,
  is_legal: true,
  wicket_type: null,
  player_out: null,
};

describe("LLMRequestCoordinator", () => {
  it("falls back from a Gemini 429 and templates later commentary during the circuit", async () => {
    const rateLimitError = new LLMProviderError("Gemini", 429);
    const primary: LLMProvider = {
      classify: vi.fn(async () => {
        throw rateLimitError;
      }),
      generate: vi.fn(async () => {
        throw rateLimitError;
      }),
    };
    const fallback: LLMProvider = {
      classify: vi.fn(async () => "moderated by Groq"),
      generate: vi.fn(async () => "Groq describes the boundary."),
    };
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const coordinator = new LLMRequestCoordinator(primary, {
      fallbackProvider: fallback,
      primaryName: "Gemini",
      fallbackName: "Groq",
    });
    const stored: string[] = [];
    const commentary = new CommentaryService(
      coordinator,
      {
        updateBallCommentary: async (_matchId, _seq, text) => {
          stored.push(text);
        },
      },
      { publish: async () => {} },
    );

    await commentary.createForBall("demo", ball, {
      innings: 1,
      runs: 12,
      wickets: 2,
      overs: "1.1",
    });
    await commentary.createForBall(
      "demo",
      { ...ball, seq: 8 },
      { innings: 1, runs: 16, wickets: 2, overs: "1.2" },
    );

    expect(stored).toEqual([
      "Groq describes the boundary.",
      "A crisp boundary!",
    ]);
    expect(primary.generate).toHaveBeenCalledTimes(1);
    expect(fallback.generate).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledTimes(1);
    await expect(
      coordinator.classify("A chat message", signal(), "moderation"),
    ).resolves.toBe("moderated by Groq");
    expect(fallback.classify).toHaveBeenCalledTimes(1);
    expect(isLLMUnavailableError(new LLMCircuitOpenError("Gemini"))).toBe(true);
  });

  it("shares the per-minute limit and schedules moderation and ask before commentary", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    let releaseFirst!: (value: string) => void;
    const firstCall = new Promise<string>((resolve) => {
      releaseFirst = resolve;
    });
    const provider: LLMProvider = {
      classify: async (text, _requestSignal, priority) => {
        calls.push(`${priority}:${text}`);
        return text;
      },
      generate: async (_prompt, input, _requestSignal, _format, priority) => {
        calls.push(`${priority}:${input}`);
        return input === "first-commentary" ? firstCall : input;
      },
    };
    const coordinator = new LLMRequestCoordinator(provider, {
      maxCallsPerMinute: 1,
    });
    const first = coordinator.generate(
      "",
      "first-commentary",
      signal(),
      "text",
      "commentary",
    );
    const laterCommentary = coordinator.generate(
      "",
      "later-commentary",
      signal(),
      "text",
      "commentary",
    );
    const ask = coordinator.generate("", "ask", signal(), "json", "ask");
    const moderation = coordinator.classify(
      "moderation",
      signal(),
      "moderation",
    );

    releaseFirst("first-commentary");
    await expect(first).resolves.toBe("first-commentary");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(moderation).resolves.toBe("moderation");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(ask).resolves.toBe("ask");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(laterCommentary).resolves.toBe("later-commentary");

    expect(calls).toEqual([
      "commentary:first-commentary",
      "moderation:moderation",
      "ask:ask",
      "commentary:later-commentary",
    ]);
  });

  it("honours Retry-After when opening the provider circuit", async () => {
    vi.useFakeTimers();
    const generate = vi
      .fn<LLMProvider["generate"]>()
      .mockRejectedValueOnce(new LLMProviderError("Gemini", 429, 5_000))
      .mockResolvedValue("recovered");
    const provider: LLMProvider = {
      classify: async () => "classified",
      generate,
    };
    const coordinator = new LLMRequestCoordinator(provider);
    const request = () =>
      coordinator.generate("", "input", signal(), "text", "ask");

    await expect(request()).rejects.toMatchObject({ status: 429 });
    await expect(request()).rejects.toBeInstanceOf(LLMCircuitOpenError);
    await vi.advanceTimersByTimeAsync(4_999);
    await expect(request()).rejects.toBeInstanceOf(LLMCircuitOpenError);
    await vi.advanceTimersByTimeAsync(1);
    await expect(request()).resolves.toBe("recovered");
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("defaults to ten calls per minute and rejects invalid limits", () => {
    expect(readLLMMaxCallsPerMinute(undefined)).toBe(10);
    expect(() => readLLMMaxCallsPerMinute("0")).toThrow(
      "LLM_MAX_CALLS_PER_MINUTE must be a positive integer",
    );
  });
});
