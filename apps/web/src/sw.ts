import { ExpirationPlugin } from "workbox-expiration";
import { createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { NetworkFirst } from "workbox-strategies";
import {
  handleWicketPushTestMessage,
  handleWicketPush,
  type WicketPushEvent,
  type WicketPushTestMessageEvent,
} from "./push-notification-handler.js";

interface NotificationClickEventLike {
  notification: {
    data?: {
      matchId?: string;
      seq?: number;
      url?: string;
    };
    close(): void;
  };
  waitUntil(promise: Promise<unknown>): void;
}

interface ServiceWorkerRuntime {
  location: Location;
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: {
      type: "window";
      includeUncontrolled: boolean;
    }): Promise<
      Array<{
        url: string;
        focus(): Promise<unknown>;
        navigate(url: string): Promise<unknown>;
      }>
    >;
    openWindow(url: string): Promise<unknown>;
  };
  addEventListener(
    type: "push",
    listener: (event: WicketPushEvent) => void,
  ): void;
  addEventListener(
    type: "notificationclick",
    listener: (event: NotificationClickEventLike) => void,
  ): void;
  addEventListener(
    type: "message",
    listener: (event: WicketPushTestMessageEvent) => void,
  ): void;
}

declare global {
  interface Window {
    __WB_MANIFEST: Array<string | { url: string; revision?: string | null }>;
  }
}

const worker = globalThis as unknown as ServiceWorkerRuntime;

precacheAndRoute(self.__WB_MANIFEST);
registerRoute(
  new NavigationRoute(createHandlerBoundToURL("/index.html"), {
    denylist: [/^\/api\//, /^\/ws(?:\/|$)/],
  }),
);

registerRoute(
  ({ request, url }) =>
    request.method === "GET" &&
    url.pathname !== "/ws" &&
    !url.pathname.startsWith("/api/auth/") &&
    (url.pathname === "/api/matches" ||
      /^\/api\/matches\/[^/]+\/(?:scorecard|balls)$/.test(url.pathname)),
  new NetworkFirst({
    cacheName: "krikbuzz-match-data",
    networkTimeoutSeconds: 3,
    plugins: [
      new ExpirationPlugin({
        maxEntries: 100,
        maxAgeSeconds: 30 * 24 * 60 * 60,
      }),
      {
        async cacheWillUpdate({ response }) {
          if (!response || response.status !== 200) return null;
          const headers = new Headers(response.headers);
          headers.set("X-Krikbuzz-Cached-At", new Date().toISOString());
          return new Response(response.clone().body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        },
      },
    ],
  }),
);

worker.addEventListener("push", (event) => {
  handleWicketPush(event, worker.registration);
});

worker.addEventListener("message", (event) => {
  handleWicketPushTestMessage(event, worker.registration);
});

worker.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const requestedUrl = new URL(
        event.notification.data?.url ?? "/",
        worker.location.origin,
      );
      if (requestedUrl.origin !== worker.location.origin) return;
      const clients = await worker.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const matchingClient = clients.find(
        (client) => new URL(client.url).pathname === requestedUrl.pathname,
      );
      if (matchingClient) {
        await matchingClient.focus();
        return;
      }
      const existingClient = clients[0];
      if (existingClient) {
        await existingClient.navigate(requestedUrl.href);
        await existingClient.focus();
        return;
      }
      await worker.clients.openWindow(requestedUrl.href);
    })(),
  );
});
