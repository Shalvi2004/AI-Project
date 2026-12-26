import { describe, expect, it, vi } from "vitest";
import {
  handleWicketPush,
  type WicketPushEvent,
} from "./push-notification-handler.js";

const createLogger = () => ({
  error: vi.fn(),
  warn: vi.fn(),
});

const runHandler = async (
  json: () => unknown,
  showNotification = vi.fn(async () => undefined),
  logger = createLogger(),
) => {
  let waited: Promise<unknown> | undefined;
  const event: WicketPushEvent = {
    data: { json },
    waitUntil(promise) {
      waited = promise;
    },
  };
  handleWicketPush(event, { showNotification }, logger);
  await waited;
  return { showNotification, logger };
};

describe("handleWicketPush", () => {
  it("shows a valid server notification payload", async () => {
    const payload = {
      title: "WICKET!",
      body: "Ravi Patel out, Samir Khan strikes. Score 54/3 (6.2 ov)",
      data: {
        matchId: "demo",
        seq: 42,
        url: "/match/demo",
      },
    };
    const { showNotification, logger } = await runHandler(() => payload);

    expect(showNotification).toHaveBeenCalledWith(
      "WICKET!",
      expect.objectContaining({
        body: payload.body,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "wicket-demo",
        data: payload.data,
      }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("falls back to a generic notification when payload validation fails", async () => {
    const { showNotification, logger } = await runHandler(() => ({
      title: 123,
      body: "Malformed title",
    }));

    expect(showNotification).toHaveBeenCalledWith(
      "Wicket!",
      expect.objectContaining({
        body: "A wicket has fallen.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "wicket-match",
      }),
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      "Invalid wicket push payload; showing a generic notice",
      expect.any(Error),
    );
  });

  it("falls back to a generic notification for an empty payload", async () => {
    const { showNotification, logger } = await runHandler(() => ({}));

    expect(showNotification).toHaveBeenCalledWith(
      "Wicket!",
      expect.objectContaining({ body: "A wicket has fallen." }),
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("catches malformed JSON and still shows the generic notification", async () => {
    const { showNotification, logger } = await runHandler(() => {
      throw new SyntaxError("Malformed JSON");
    });

    expect(showNotification).toHaveBeenCalledWith(
      "Wicket!",
      expect.objectContaining({ body: "A wicket has fallen." }),
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("warns once and resolves waitUntil when notification display fails", async () => {
    const showNotification = vi.fn(async () => {
      throw new Error("Permission denied");
    });
    const logger = createLogger();
    let waited: Promise<unknown> | undefined;
    const event: WicketPushEvent = {
      data: { json: () => ({ title: "WICKET!", body: "A wicket fell." }) },
      waitUntil(promise) {
        waited = promise;
      },
    };

    handleWicketPush(event, { showNotification }, logger);

    await expect(waited).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      "Failed to display wicket push notification",
      expect.any(Error),
    );
  });
});
