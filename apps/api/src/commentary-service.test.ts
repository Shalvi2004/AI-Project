import { describe, expect, it, vi } from "vitest";
import { CommentaryService } from "./commentary-service.js";
import type { LLMProvider } from "./llm-provider.js";
import type {
  CommentaryRepository,
  MatchPublisher,
} from "./match-repository.js";
import type { ScorecardBall } from "./scorecard-service.js";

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

describe("CommentaryService", () => {
  it("uses templates for ordinary dots, singles, and non-notable runs", async () => {
    const generated = vi.fn(async () => "Unexpected AI commentary");
    const stored: string[] = [];
    const service = new CommentaryService(
      {
        classify: async () => "",
        generate: generated,
      },
      {
        updateBallCommentary: async (_matchId, _seq, commentary) => {
          stored.push(commentary);
        },
      },
      { publish: async () => {} },
    );

    for (const [seq, runs] of [
      [1, 0],
      [2, 1],
      [3, 2],
    ]) {
      await service.createForBall(
        "demo",
        { ...ball, seq, runs_bat: runs },
        { innings: 1, runs: 12, wickets: 2, overs: "1.1" },
      );
    }

    expect(generated).not.toHaveBeenCalled();
    expect(stored).toEqual(["A dot ball.", "1 run taken.", "2 runs taken."]);
  });

  it("sends only the structured ball and minimal state, then stores a template on invalid output", async () => {
    let submitted: unknown;
    let stored: string | undefined;
    let broadcast = "";
    const provider: LLMProvider = {
      classify: async () => "",
      generate: async (_prompt, input) => {
        submitted = JSON.parse(input);
        return '{"abusive":false,"reason":""}';
      },
    };
    const repository: CommentaryRepository = {
      updateBallCommentary: async (_matchId, _seq, commentary) => {
        stored = commentary;
      },
    };
    const publisher: MatchPublisher = {
      publish: async (_channel, message) => {
        broadcast = message;
      },
    };

    await new CommentaryService(provider, repository, publisher).createForBall(
      "demo",
      ball,
      { innings: 1, runs: 12, wickets: 2, overs: "1.1" },
    );

    expect(submitted).toEqual({
      ball,
      state: { innings: 1, runs: 12, wickets: 2, overs: "1.1" },
    });
    expect(stored).toBe("A crisp boundary!");
    expect(JSON.parse(broadcast)).toEqual({
      type: "commentary",
      seq: 7,
      text: "A crisp boundary!",
    });
  });
});
