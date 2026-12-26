import { afterEach, describe, expect, it, vi } from "vitest";
import webPush from "web-push";
import { buildWicketNotification, WebPushService } from "./push-service.js";
import type {
  PushSubscriptionRecord,
  PushSubscriptionRepository,
} from "./push-repository.js";

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(),
  },
}));

const config = {
  publicKey: "public-vapid-key",
  privateKey: "private-vapid-key",
  subject: "mailto:admin@example.com",
};

const wicket = {
  seq: 7,
  innings: 1,
  over: 6,
  ball_in_over: 3,
  batter: "Ravi Patel",
  bowler: "Samir Khan",
  runs_bat: 0,
  extra_type: null,
  extra_runs: 0,
  is_legal: true,
  wicket_type: "caught",
  player_out: "Ravi Patel",
};

class MemoryPushSubscriptionRepository implements PushSubscriptionRepository {
  readonly subscriptions: PushSubscriptionRecord[] = [
    {
      endpoint: "https://push.example/subscription",
      p256dh: "p256dh-key",
      auth: "auth-key",
    },
  ];
  readonly deleted: string[] = [];

  async upsertSubscription() {}

  async listSubscriptions() {
    return this.subscriptions;
  }

  async deleteSubscription(endpoint: string) {
    this.deleted.push(endpoint);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WebPushService", () => {
  it("builds the expected wicket notification payload", () => {
    expect(
      buildWicketNotification("match 1", wicket, {
        runs: 54,
        wickets: 3,
        overs: "6.2",
      }),
    ).toEqual({
      title: "WICKET!",
      body: "Ravi Patel out, Samir Khan strikes. Score 54/3 (6.2 ov)",
      data: {
        matchId: "match 1",
        seq: 7,
        url: "/match/match%201",
      },
    });
  });

  it("removes subscriptions whose push endpoint reports 410", async () => {
    const repository = new MemoryPushSubscriptionRepository();
    vi.mocked(webPush.sendNotification).mockRejectedValue(
      Object.assign(new Error("Gone"), { statusCode: 410 }),
    );
    const service = new WebPushService(repository, config);

    await service.notifyWicket("demo", wicket, {
      runs: 54,
      wickets: 3,
      overs: "6.2",
    });

    expect(repository.deleted).toEqual(["https://push.example/subscription"]);
  });

  it("does not send when any VAPID setting is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const repository = new MemoryPushSubscriptionRepository();
    const service = new WebPushService(repository, {
      ...config,
      privateKey: "",
    });

    await service.notifyWicket("demo", wicket, {
      runs: 54,
      wickets: 3,
      overs: "6.2",
    });

    expect(service.enabled).toBe(false);
    expect(repository.subscriptions).toHaveLength(1);
    expect(webPush.sendNotification).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("VAPID_PRIVATE_KEY"),
    );
  });
});
