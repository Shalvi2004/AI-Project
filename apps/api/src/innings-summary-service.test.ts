import { describe, expect, it } from "vitest";
import { InningsSummaryService } from "./innings-summary-service.js";
import type { LLMProvider } from "./llm-provider.js";
import type {
  InningsSummaryRecord,
  InningsSummaryRepository,
} from "./match-repository.js";
import type { ScorecardBall } from "./scorecard-service.js";

const balls: ScorecardBall[] = [
  {
    seq: 1,
    innings: 1,
    over: 0,
    ball_in_over: 1,
    batter: "Batter A",
    bowler: "Bowler A",
    runs_bat: 4,
    extra_type: null,
    extra_runs: 0,
    is_legal: true,
    wicket_type: null,
    player_out: null,
  },
];

describe("InningsSummaryService", () => {
  it("persists and broadcasts three highlights derived from the stored scorecard", async () => {
    const saved: InningsSummaryRecord[] = [];
    const published: string[] = [];
    const repository: InningsSummaryRepository = {
      saveInningsSummary: async (_matchId, summary) => void saved.push(summary),
    };
    const provider: LLMProvider = {
      classify: async () => "",
      generate: async () =>
        JSON.stringify({
          highlights: [
            "Batter A struck a boundary.",
            "Bowler A delivered the opening over.",
            "The innings reached 4 runs.",
          ],
        }),
    };
    const service = new InningsSummaryService(provider, repository, {
      publish: async (_channel, message) => void published.push(message),
    });

    await service.summarize("demo", 1, balls, 1);

    expect(saved[0]).toMatchObject({
      innings: 1,
      runs: 4,
      wickets: 0,
      highlights: [
        "Batter A struck a boundary.",
        "Bowler A delivered the opening over.",
        "The innings reached 4 runs.",
      ],
    });
    expect(JSON.parse(published[0])).toMatchObject({
      type: "innings_summary",
      innings: 1,
      highlights: saved[0].highlights,
    });
  });
});
