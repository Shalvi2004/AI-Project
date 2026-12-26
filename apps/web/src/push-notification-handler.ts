interface PushPayload {
  title?: string;
  body?: string;
  data?: {
    matchId?: string;
    seq?: number;
    url?: string;
  };
}

export interface WicketPushEvent {
  data?: { json(): unknown };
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
      let payload: PushPayload = {};
      try {
        payload = (event.data?.json() as PushPayload | undefined) ?? {};
      } catch (error) {
        logger.error("Invalid wicket push payload", error);
      }

      try {
        await registration.showNotification(payload.title ?? "WICKET!", {
          body: payload.body ?? "A wicket has fallen.",
          icon: "/icons/pwa-192.png",
          badge: "/icons/pwa-192.png",
          tag: `wicket-${payload.data?.matchId ?? "match"}`,
          data: payload.data,
        });
      } catch (error) {
        logger.warn("Failed to display wicket push notification", error);
      }
    })(),
  );
};
