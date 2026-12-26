import { useEffect, useState } from "react";
import { apiRequest } from "./api.js";

type NotificationState =
  "checking" | "idle" | "unsupported" | "blocked" | "subscribed" | "error";

const stateMessage: Record<Exclude<NotificationState, "checking">, string> = {
  idle: "Get a notification when a wicket falls.",
  unsupported: "Push notifications aren't supported by this browser.",
  blocked:
    "Notifications are blocked. Change your browser settings to enable them.",
  subscribed: "You'll be notified about wickets in this match.",
  error: "Could not update wicket notifications. Please try again.",
};

const urlBase64ToUint8Array = (value: string) => {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = window.atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const supportsPush = () =>
  typeof navigator.serviceWorker !== "undefined" &&
  typeof window.PushManager !== "undefined" &&
  typeof Notification !== "undefined";

export function WicketNotificationsToggle({
  matchId,
  token,
}: {
  matchId: string;
  token: string | null;
}) {
  const [state, setState] = useState<NotificationState>("checking");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!supportsPush()) {
        if (active) setState("unsupported");
        return;
      }
      if (Notification.permission === "denied") {
        if (active) setState("blocked");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (active) {
        setState(subscription ? "subscribed" : "idle");
      }
    })().catch(() => {
      if (active) setState("error");
    });
    return () => {
      active = false;
    };
  }, []);

  const toggle = async () => {
    if (busy || !supportsPush()) return;
    setBusy(true);
    try {
      if (state === "subscribed") {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (!subscription) {
          setState("idle");
          return;
        }
        await subscription.unsubscribe();
        await apiRequest("/api/push/unsubscribe", {
          method: "POST",
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        setState("idle");
        return;
      }

      if (Notification.permission === "denied") {
        setState("blocked");
        return;
      }
      const permission =
        Notification.permission === "granted"
          ? "granted"
          : await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "idle");
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(
            (await apiRequest<{ publicKey: string }>("/api/push/public-key"))
              .publicKey,
          ),
        }));
      try {
        await apiRequest(
          "/api/push/subscribe",
          {
            method: "POST",
            body: JSON.stringify({
              subscription: subscription.toJSON(),
              matchId,
            }),
          },
          token,
        );
      } catch (error) {
        if (!existing) await subscription.unsubscribe();
        throw error;
      }
      setState("subscribed");
    } catch {
      setState("error");
    } finally {
      setBusy(false);
    }
  };

  const shownState = state === "checking" ? "idle" : state;
  return (
    <section className="wicket-notifications" aria-label="Wicket notifications">
      <button
        aria-pressed={state === "subscribed"}
        className="wicket-notifications-toggle"
        disabled={
          busy ||
          state === "checking" ||
          state === "unsupported" ||
          state === "blocked"
        }
        onClick={() => void toggle()}
        type="button"
      >
        Notify me about wickets
      </button>
      <p
        aria-live="polite"
        className={`wicket-notifications-state state-${shownState}`}
      >
        {state === "checking"
          ? "Checking notification support…"
          : stateMessage[state]}
      </p>
    </section>
  );
}
