import * as webPush from "web-push"
import type { ScorecardBall } from "./scorecard-service.js";
import type {
  PushSubscriptionRecord,
  PushSubscriptionRepository,
} from "./push-repository.js";

const MAX_CONCURRENT_SENDS = 8;
const SEND_TIMEOUT_MS = 5_000;

export interface WicketScore {
  runs: number;
  wickets: number;
  overs: string;
}

export interface WicketNotification {
  title: "WICKET!";
  body: string;
  data: {
    matchId: string;
    seq: number;
    url: string;
  };
}

export interface WicketNotifier {
  notifyWicket(
    matchId: string,
    ball: ScorecardBall,
    score: WicketScore,
  ): Promise<void>;
}

export const buildWicketNotification = (
  matchId: string,
  ball: ScorecardBall,
  score: WicketScore,
): WicketNotification => ({
  title: "WICKET!",
  body: `${ball.player_out ?? ball.batter} out, ${ball.bowler} strikes. Score ${score.runs}/${score.wickets} (${score.overs} ov)`,
  data: {
    matchId,
    seq: ball.seq,
    url: `/match/${encodeURIComponent(matchId)}`,
  },
});

const getStatusCode = (error: unknown): number | undefined => {
  if (
    typeof error !== "object" ||
    error === null ||
    !("statusCode" in error) ||
    typeof error.statusCode !== "number"
  ) {
    return undefined;
  }
  return error.statusCode;
};

export class WebPushService implements WicketNotifier {
  readonly enabled: boolean;
  readonly publicKey: string | undefined;

  constructor(
    private readonly repository: PushSubscriptionRepository,
    config: {
      publicKey?: string;
      privateKey?: string;
      subject?: string;
    },
    private readonly client: Pick<
      typeof webPush,
      "setVapidDetails" | "sendNotification"
    > = webPush,
  ) {
    const publicKey = config.publicKey?.trim();
    const privateKey = config.privateKey?.trim();
    const subject = config.subject?.trim();
    const missing = [
      ["VAPID_PUBLIC_KEY", publicKey],
      ["VAPID_PRIVATE_KEY", privateKey],
      ["VAPID_SUBJECT", subject],
    ]
      .filter(([, value]) => !value?.trim())
      .map(([name]) => name);

    if (!publicKey || !privateKey || !subject) {
      console.warn(
        `Web Push disabled: missing ${missing.join(", ")} environment variable(s).`,
      );
      this.enabled = false;
      this.publicKey = undefined;
      return;
    }

    try {
      this.client.setVapidDetails(subject, publicKey, privateKey);
      this.enabled = true;
      this.publicKey = publicKey;
    } catch (error) {
      console.warn("Web Push disabled: VAPID configuration is invalid.", error);
      this.enabled = false;
      this.publicKey = undefined;
    }
  }

  async notifyWicket(
    matchId: string,
    ball: ScorecardBall,
    score: WicketScore,
  ): Promise<void> {
    if (!this.enabled) return;

    const subscriptions = await this.repository.listSubscriptions(matchId);
    const notification = buildWicketNotification(matchId, ball, score);
    let nextIndex = 0;
    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENT_SENDS, subscriptions.length) },
      async () => {
        while (nextIndex < subscriptions.length) {
          const subscription = subscriptions[nextIndex];
          nextIndex += 1;
          await this.sendToSubscription(subscription, notification);
        }
      },
    );
    await Promise.all(workers);
  }

  private async sendToSubscription(
    subscription: PushSubscriptionRecord,
    notification: WicketNotification,
  ): Promise<void> {
    try {
      await this.client.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        JSON.stringify(notification),
        { TTL: 60, timeout: SEND_TIMEOUT_MS, urgency: "high" },
      );
    } catch (error) {
      const statusCode = getStatusCode(error);
      if (statusCode === 404 || statusCode === 410) {
        try {
          await this.repository.deleteSubscription(subscription.endpoint);
        } catch (cleanupError) {
          console.error("Failed to remove expired push subscription", {
            error: cleanupError,
          });
        }
        return;
      }
      console.error("Web Push delivery failed", {
        statusCode,
        error,
      });
    }
  }
}
