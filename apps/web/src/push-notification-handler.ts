interface WicketPushPayload {
  title: string;
  body: string;
  data?: {
    matchId: string;
    seq: number;
    url: string;
  };
}

const genericPayload: WicketPushPayload = {
  title: "Wicket!",
  body: "A wicket has fallen.",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parsePayload = (value: unknown): WicketPushPayload | undefined => {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.title !== "string" ||
    !value.title.trim() ||
    typeof value.body !== "string" ||
    !value.body.trim()
  ) {
    return undefined;
  }

  let data: WicketPushPayload["data"];
  if (value.data !== undefined) {
    if (!isRecord(value.data)) return undefined;
    if (
      (value.data.matchId !== undefined &&
        typeof value.data.matchId !== "string") ||
      (value.data.seq !== undefined &&
        (typeof value.data.seq !== "number" ||
          !Number.isSafeInteger(value.data.seq))) ||
      (value.data.url !== undefined && typeof value.data.url !== "string")
    ) {
      return undefined;
    }
    data = {
      matchId:
        typeof value.data.matchId === "string" && value.data.matchId
          ? value.data.matchId
          : "match",
      seq:
        typeof value.data.seq === "number" && value.data.seq > 0
          ? value.data.seq
          : 0,
      url: typeof value.data.url === "string" ? value.data.url : "/",
    };
  }

  return {
    title: value.title,
    body: value.body,
    data,
  };
};

export interface WicketPushEvent {
  data?: { json(): unknown };
  waitUntil(promise: Promise<unknown>): void;
}

export interface WicketPushTestMessageEvent {
  data: unknown;
  waitUntil(promise: Promise<unknown>): void;
}

type NotificationRegistration = Pick<
  ServiceWorkerRegistration,
  "showNotification"
>;
type PushLogger = Pick<Console, "error" | "warn">;

export const handleWicketPush = (
  event: WicketPushEvent,
  registration: NotificationRegistration,
  logger: PushLogger = console,
): void => {
  event.waitUntil(
    (async () => {
      let payload = genericPayload;
      try {
        const parsed = parsePayload(event.data?.json());
        if (!parsed) {
          throw new Error(
            "Expected a wicket push with string title and body fields.",
          );
        }
        payload = parsed;
      } catch (error) {
        logger.warn(
          "Invalid wicket push payload; showing a generic notice",
          error,
        );
      }

      try {
        await registration.showNotification(payload.title, {
          body: payload.body,
          icon: "/icons/icon-192.png",
          badge: "/icons/icon-192.png",
          tag: `wicket-${payload.data?.matchId ?? "match"}`,
          data: payload.data,
        });
      } catch (error) {
        logger.warn("Failed to display wicket push notification", error);
      }
    })(),
  );
};

export const handleWicketPushTestMessage = (
  event: WicketPushTestMessageEvent,
  registration: NotificationRegistration,
  logger: PushLogger = console,
): void => {
  if (
    !isRecord(event.data) ||
    event.data.type !== "krikbuzz:test-wicket-push" ||
    !("payload" in event.data)
  ) {
    return;
  }
  const message = event.data;
  handleWicketPush(
    {
      data: { json: () => message.payload },
      waitUntil: (promise) => event.waitUntil(promise),
    },
    registration,
    logger,
  );
};
