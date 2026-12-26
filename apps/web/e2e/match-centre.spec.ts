import {
  expect,
  test,
  type Page,
  type Route,
  type WebSocketRoute,
} from "@playwright/test";

const match = {
  id: "demo",
  home_team: "India",
  away_team: "Australia",
  format: "T20",
  status: "live",
};

interface MockSpeechRecognition {
  lang: string;
  onresult:
    | ((event: {
        results: ArrayLike<{
          isFinal: boolean;
          0: { transcript: string };
        }>;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

declare global {
  interface Window {
    mockSpeechRecognition?: MockSpeechRecognition;
    mockPushState?: {
      permissionRequests: number;
      unsubscribeCalls: number;
      subscription: {
        endpoint: string;
        keys: { p256dh: string; auth: string };
        toJSON(): { endpoint: string; keys: { p256dh: string; auth: string } };
        unsubscribe(): Promise<boolean>;
      } | null;
    };
  }
}

const innings = (runs: number) => ({
  innings: 1,
  runs,
  wickets: 2,
  legal_balls: 58,
  overs: "9.4",
  run_rate: Number((runs / (58 / 6)).toFixed(2)),
  batters: [],
  current_batters: [],
  bowlers: [],
  current_bowler: null,
  extras: { total: 0, wides: 0, no_balls: 0, byes: 0, leg_byes: 0, penalty: 0 },
  fall_of_wickets: [],
  innings_over: false,
});

const ball = (seq: number, runs: number) => ({
  type: "ball",
  seq,
  innings: 1,
  over: 9,
  ball_in_over: seq,
  batter: "Aarav Patel",
  bowler: "Samir Khan",
  runs_bat: runs,
  extra_type: null,
  extra_runs: 0,
  is_legal: true,
  wicket_type: null,
  player_out: null,
});

const respond = async (route: Route, data: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(data),
  });

const mockMatchApi = async (
  page: Page,
  scorecardRuns: () => number,
  balls: ReturnType<typeof ball>[] = [],
  pushSubscribeStatus = 201,
) => {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/matches") {
      await respond(route, { matches: [match] });
    } else if (url.pathname === "/api/push/public-key") {
      await respond(route, { publicKey: "B".repeat(87) });
    } else if (url.pathname === "/api/push/subscribe") {
      await respond(
        route,
        { subscribed: pushSubscribeStatus === 201 },
        pushSubscribeStatus,
      );
    } else if (url.pathname === "/api/push/unsubscribe") {
      await respond(route, { unsubscribed: true });
    } else if (url.pathname === "/api/matches/demo/balls") {
      await respond(route, { balls });
    } else if (url.pathname === "/api/matches/demo/scorecard") {
      await respond(route, {
        match_id: "demo",
        innings: [innings(scorecardRuns())],
      });
    } else if (url.pathname === "/api/matches/demo/leaderboard") {
      await respond(route, { leaderboard: [] });
    } else if (url.pathname === "/api/matches/demo/chat") {
      await respond(route, { messages: [] });
    } else if (url.pathname === "/api/matches/demo/predictions") {
      await respond(route, { predictions: [] });
    } else {
      await respond(route, { error: "Not found" }, 404);
    }
  });
};

const mockPushSupport = async (
  page: Page,
  permission: "default" | "denied",
) => {
  await page.addInitScript((initialPermission) => {
    const state = {
      permissionRequests: 0,
      unsubscribeCalls: 0,
      subscription: null as Window["mockPushState"] extends infer T
        ? T extends { subscription: infer S }
          ? S
          : never
        : never,
    };
    const subscription = {
      endpoint: "https://push.example/subscription",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
      toJSON() {
        return {
          endpoint: this.endpoint,
          keys: this.keys,
        };
      },
      async unsubscribe() {
        state.unsubscribeCalls += 1;
        state.subscription = null;
        return true;
      },
    };
    state.subscription = null;
    const pushManager = {
      async getSubscription() {
        return state.subscription;
      },
      async subscribe() {
        state.subscription = subscription;
        return subscription;
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { ready: Promise.resolve({ pushManager }) },
    });
    Object.defineProperty(window, "PushManager", {
      configurable: true,
      value: class PushManager {},
    });
    class MockNotification {
      static permission = initialPermission;
      static async requestPermission() {
        state.permissionRequests += 1;
        MockNotification.permission = "granted";
        return "granted";
      }
    }
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: MockNotification,
    });
    window.mockPushState = state;
  }, permission);
};

test("wicket notifications show unsupported and blocked states", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: undefined,
    });
  });
  await mockMatchApi(page, () => 100);
  await page.routeWebSocket("**/ws?*", () => {});
  await page.goto("/match/demo");

  await expect(
    page.getByText("Push notifications aren't supported by this browser."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Notify me about wickets" }),
  ).toBeDisabled();

  await mockPushSupport(page, "denied");
  await page.goto("/match/demo");
  await expect(
    page.getByText(
      "Notifications are blocked. Change your browser settings to enable them.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Notify me about wickets" }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() => window.mockPushState?.permissionRequests),
  ).toBe(0);
});

test("wicket notification toggle requests permission on click and unsubscribes", async ({
  page,
}) => {
  await mockPushSupport(page, "default");
  await mockMatchApi(page, () => 100);
  await page.routeWebSocket("**/ws?*", () => {});
  await page.goto("/match/demo");
  const toggle = page.getByRole("button", {
    name: "Notify me about wickets",
  });

  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(
    await page.evaluate(() => window.mockPushState?.permissionRequests),
  ).toBe(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("You'll be notified about wickets in this match."),
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.mockPushState?.permissionRequests),
  ).toBe(1);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(
    await page.evaluate(() => window.mockPushState?.unsubscribeCalls),
  ).toBe(1);
});

test("wicket notification toggle reports subscription errors", async ({
  page,
}) => {
  await mockPushSupport(page, "default");
  await mockMatchApi(page, () => 100, [], 503);
  await page.routeWebSocket("**/ws?*", () => {});
  await page.goto("/match/demo");
  await page.getByRole("button", { name: "Notify me about wickets" }).click();

  await expect(
    page.getByText("Could not update wicket notifications. Please try again."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Notify me about wickets" }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("fans can create an account", async ({ page }) => {
  await page.route("**/api/auth/signup", (route) =>
    respond(
      route,
      {
        token: "test-token",
        user: {
          id: "fan-1",
          email: "asha@example.com",
          name: "Asha",
          role: "fan",
        },
      },
      201,
    ),
  );
  await page.route("**/api/matches", (route) =>
    respond(route, { matches: [] }),
  );

  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha");
  await page.getByLabel("Email address").fill("asha@example.com");
  await page.getByLabel("Password").fill("matchday123");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByText("No matches just yet")).toBeVisible();
  await expect(page.getByText("Asha")).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("an expired API session clears saved auth and prompts the fan to sign in", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("krikbuzz.token", "expired-token");
    localStorage.setItem(
      "krikbuzz.user",
      JSON.stringify({
        id: "fan-1",
        email: "asha@example.com",
        name: "Asha",
        role: "fan",
      }),
    );
  });
  await mockMatchApi(page, () => 100);
  await page.route("**/api/matches/demo/predictions", (route) =>
    respond(route, { error: "Invalid or expired token" }, 401),
  );
  await page.routeWebSocket("**/ws?*", () => {});

  await page.goto("/match/demo");

  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: "Good to have you back." }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText(
    "Your session expired. Please sign in again.",
  );
  expect(
    await page.evaluate(() => ({
      token: localStorage.getItem("krikbuzz.token"),
      user: localStorage.getItem("krikbuzz.user"),
    })),
  ).toEqual({ token: null, user: null });
});

test("fans can ask the match a question by voice", async ({ page }) => {
  let submittedQuestion: string | undefined;
  await page.addInitScript(() => {
    class MockSpeechRecognition {
      lang = "";
      onresult: MockSpeechRecognition["onresult"] = null;
      onerror: MockSpeechRecognition["onerror"] = null;
      onend: MockSpeechRecognition["onend"] = null;

      constructor() {
        window.mockSpeechRecognition = this;
      }

      start() {}

      stop() {
        this.onend?.();
      }
    }

    Object.defineProperty(window, "SpeechRecognition", {
      value: MockSpeechRecognition,
    });
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/matches") {
      await respond(route, { matches: [match] });
    } else if (url.pathname === "/api/matches/demo/balls") {
      await respond(route, { balls: [] });
    } else if (url.pathname === "/api/matches/demo/scorecard") {
      await respond(route, { match_id: "demo", innings: [innings(100)] });
    } else if (url.pathname === "/api/matches/demo/leaderboard") {
      await respond(route, { leaderboard: [] });
    } else if (url.pathname === "/api/matches/demo/chat") {
      await respond(route, { messages: [] });
    } else if (url.pathname === "/api/matches/demo/predictions") {
      await respond(route, { predictions: [] });
    } else if (url.pathname === "/api/matches/demo/ask") {
      submittedQuestion = route.request().postDataJSON().question;
      await respond(route, { answer: "Aarav Patel scored the most." });
    } else {
      await respond(route, { error: "Not found" }, 404);
    }
  });
  await page.routeWebSocket("**/ws?*", () => {});
  await page.goto("/match/demo");

  await page.getByRole("button", { name: "Ask by voice" }).click();
  await expect(page.locator(".ask-speech-status")).toContainText(
    "Listening. Speak your question.",
  );
  await expect
    .poll(() => page.evaluate(() => window.mockSpeechRecognition?.lang))
    .toBe("en-IN");
  await page.evaluate(() => {
    window.mockSpeechRecognition?.onresult?.({
      results: [
        {
          isFinal: true,
          0: { transcript: "Who scored the most?" },
        },
      ],
    });
  });

  await expect(page.getByLabel("Ask the match a question")).toHaveValue(
    "Who scored the most?",
  );
  await expect(page.locator(".ask-response")).toContainText(
    "Aarav Patel scored the most.",
  );
  expect(submittedQuestion).toBe("Who scored the most?");
});

test("the scoreboard refreshes when a live ball arrives", async ({ page }) => {
  let scorecardRuns = 100;
  let sendLiveBall: (() => void) | undefined;
  await mockMatchApi(page, () => scorecardRuns);
  await page.routeWebSocket("**/ws?*", (socket) => {
    sendLiveBall = () => {
      scorecardRuns = 101;
      socket.send(JSON.stringify(ball(1, 1)));
    };
  });

  await page.goto("/match/demo");
  await expect(page.locator(".score-numbers strong")).toContainText("100/2");
  expect(sendLiveBall).toBeDefined();
  sendLiveBall?.();
  await expect(page.locator(".score-numbers strong")).toContainText("101/2");
  await expect(
    page.getByText("Aarav Patel", { exact: true }).first(),
  ).toBeVisible();
});

test("reconnect resumes from the last sequence and catches up", async ({
  page,
}) => {
  await mockMatchApi(page, () => 101);
  const requestedSince: string[] = [];
  await page.routeWebSocket("**/ws?*", (socket) => {
    const url = new URL(socket.url());
    const since = url.searchParams.get("since") ?? "";
    requestedSince.push(since);
    const timeout = setTimeout(() => {
      if (since === "0") {
        socket.send(JSON.stringify(ball(1, 1)));
        setTimeout(() => {
          void socket.close({ code: 1011, reason: "test reconnect" });
        }, 100);
      } else if (since === "1") {
        const replayedBall = {
          ...ball(2, 4),
          commentary: "Replayed commentary is available.",
        };
        socket.send(JSON.stringify(replayedBall));
        socket.send(JSON.stringify(replayedBall));
      }
    }, 120);
    socket.onClose(() => clearTimeout(timeout));
  });

  await page.goto("/match/demo");
  await expect(page.locator(".connection-sequence")).toContainText(
    "UP TO BALL 2",
    {
      timeout: 10_000,
    },
  );
  expect(requestedSince).toContain("1");
  await expect(page.locator(".ball-strip .ball-chip")).toHaveCount(2);
  await expect(page.locator(".ball-strip .ball-chip").nth(0)).toHaveAttribute(
    "title",
    "Ball 1",
  );
  await expect(page.locator(".ball-strip .ball-chip").nth(1)).toHaveAttribute(
    "title",
    "Ball 2",
  );
  await expect(
    page.getByText("Replayed commentary is available."),
  ).toBeVisible();
});

test("match centre fits a 360px viewport without horizontal scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockMatchApi(page, () => 101);
  await page.routeWebSocket("**/ws?*", () => {});

  await page.goto("/match/demo");
  await expect(
    page.getByRole("heading", { name: "India vs Australia" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Mobile navigation" }),
  ).toBeVisible();

  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    content: document.documentElement.scrollWidth,
  }));
  expect(widths.content).toBeLessThanOrEqual(widths.viewport);
});

test("match panels show loading, empty, and retryable error states", async ({
  page,
}) => {
  let chatRecovered = false;
  let leaderboardRecovered = false;
  let predictionRecovered = false;
  let askRequests = 0;

  await page.addInitScript(() => {
    localStorage.setItem("krikbuzz.token", "test-token");
    localStorage.setItem(
      "krikbuzz.user",
      JSON.stringify({
        id: "fan-1",
        email: "asha@example.com",
        name: "Asha",
        role: "fan",
      }),
    );
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/matches") {
      await respond(route, { matches: [match] });
    } else if (url.pathname === "/api/matches/demo/scorecard") {
      await respond(route, { match_id: "demo", innings: [innings(100)] });
    } else if (url.pathname === "/api/matches/demo/leaderboard") {
      if (!leaderboardRecovered) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await respond(route, { error: "Unavailable" }, 503);
      } else {
        await respond(route, { leaderboard: [] });
      }
    } else if (url.pathname === "/api/matches/demo/chat") {
      if (!chatRecovered) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await respond(route, { error: "Unavailable" }, 503);
      } else {
        await respond(route, { messages: [] });
      }
    } else if (url.pathname === "/api/matches/demo/predictions") {
      if (!predictionRecovered) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await respond(route, { error: "Unavailable" }, 503);
      } else {
        await respond(route, { predictions: [] });
      }
    } else if (url.pathname === "/api/matches/demo/ask") {
      if (askRequests++ === 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        await respond(route, { error: "Unavailable" }, 503);
      } else {
        await respond(route, {
          answer: "Aarav Patel has the best strike rate.",
        });
      }
    } else {
      await respond(route, { error: "Not found" }, 404);
    }
  });
  await page.routeWebSocket("**/ws?*", () => {});

  await page.goto("/match/demo");

  const chat = page.locator(".chat-panel");
  const leaderboard = page.locator(".leaderboard-panel");
  const predictions = page.locator(".prediction-panel");
  await expect(chat.locator(".skeleton-stack")).toBeVisible();
  await expect(leaderboard.locator(".skeleton-stack")).toBeVisible();
  await expect(predictions.locator(".skeleton-stack")).toBeVisible();
  await expect(chat.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(
    leaderboard.getByRole("button", { name: "Try again" }),
  ).toBeVisible();
  await expect(
    predictions.getByRole("button", { name: "Try again" }),
  ).toBeVisible();

  chatRecovered = true;
  leaderboardRecovered = true;
  predictionRecovered = true;
  await chat.getByRole("button", { name: "Try again" }).click();
  await leaderboard.getByRole("button", { name: "Try again" }).click();
  await predictions.getByRole("button", { name: "Try again" }).click();
  await expect(
    chat.getByText("Be the first to react to the match."),
  ).toBeVisible();
  await expect(
    leaderboard.getByText("Every great run starts with one pick."),
  ).toBeVisible();
  await expect(
    predictions.getByText("No pick yet. Choose a run range for the next over."),
  ).toBeVisible();

  await page.getByLabel("Ask the match a question").fill("Best strike rate?");
  await page.getByRole("button", { name: "Ask question" }).click();
  await expect(page.locator(".ask-response")).toContainText(
    "Checking the scorecard",
  );
  const askError = page.locator(".ask-error");
  await expect(
    askError.getByRole("button", { name: "Try again" }),
  ).toBeVisible();
  await askError.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".ask-response")).toContainText(
    "Aarav Patel has the best strike rate.",
  );
});

test("the live feed can be manually retried after going offline", async ({
  page,
}) => {
  let socketConnections = 0;
  let activeSocket: WebSocketRoute | undefined;
  await mockMatchApi(page, () => 100);
  await page.routeWebSocket("**/ws?*", (socket) => {
    socketConnections += 1;
    activeSocket = socket;
    if (socketConnections > 1) {
      socket.send(JSON.stringify(ball(1, 1)));
    }
  });

  await page.goto("/match/demo");
  await expect(page.locator(".connection-banner")).toContainText(
    "You’re on the live feed",
  );
  await page.context().setOffline(true);
  activeSocket?.close({ code: 1001, reason: "offline test" });
  await expect(page.locator(".connection-banner")).toContainText(
    "You’re offline",
  );
  await page
    .locator(".feed-list")
    .getByRole("button", { name: "Try again" })
    .click();
  await page.context().setOffline(false);

  await expect(page.locator(".connection-sequence")).toContainText(
    "UP TO BALL 1",
    { timeout: 10_000 },
  );
  expect(socketConnections).toBeGreaterThanOrEqual(2);
});

test("cached ball history stays readable and shows the offline update time", async ({
  page,
}) => {
  await mockMatchApi(page, () => 100, [ball(1, 4)]);
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws?*", (connection) => {
    socket = connection;
  });
  await page.route("**/api/health", (route) =>
    route.abort("internetdisconnected"),
  );

  await page.goto("/match/demo");
  await expect(page.locator(".feed-item")).toContainText("Aarav Patel");
  await page.context().setOffline(true);
  socket?.close({ code: 1001, reason: "offline test" });

  const healthFailure = page.waitForEvent("requestfailed", (request) =>
    new URL(request.url()).pathname.endsWith("/api/health"),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await healthFailure;

  await expect(page.locator(".offline-banner")).toContainText(
    "Offline: showing the last known score",
  );
  await expect(page.locator(".offline-banner")).toContainText("Last updated");
  await expect(page.locator(".feed-item")).toContainText("Aarav Patel");
});

test("an open WebSocket suppresses the offline banner after an API network failure", async ({
  page,
}) => {
  await mockMatchApi(page, () => 100);
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/ws?*", (connection) => {
    socket = connection;
  });
  await page.route("**/api/health", (route) =>
    route.abort("internetdisconnected"),
  );
  await page.goto("/match/demo");
  await expect(page.locator(".connection-banner")).toContainText(
    "You’re on the live feed",
  );

  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    window.dispatchEvent(new Event("offline"));
  });
  const healthFailure = page.waitForEvent("requestfailed", (request) =>
    new URL(request.url()).pathname.endsWith("/api/health"),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await healthFailure;
  await expect(page.locator(".offline-banner")).toHaveCount(0);

  socket?.close({ code: 1001, reason: "offline test" });
  await expect(page.locator(".offline-banner")).toContainText(
    "Offline: showing the last known score",
  );
});

test("a successful health check clears the offline banner", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
  });
  await mockMatchApi(page, () => 100);
  let healthAvailable = false;
  await page.route("**/api/health", async (route) => {
    if (healthAvailable) {
      await respond(route, { status: "ok" });
    } else {
      await route.abort("internetdisconnected");
    }
  });
  await page.goto("/match/demo");
  await page.waitForLoadState("networkidle");

  const healthFailure = page.waitForEvent("requestfailed", (request) =>
    new URL(request.url()).pathname.endsWith("/api/health"),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await healthFailure;
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  await expect(page.locator(".offline-banner")).toContainText(
    "Offline: showing the last known score",
  );

  healthAvailable = true;
  const healthResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/api/health"),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await healthResponse;
  await expect(page.locator(".offline-banner")).toHaveCount(0);
});

test("HTTP API errors are not treated as network failures", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
  });
  await mockMatchApi(page, () => 100);
  await page.route("**/api/health", (route) =>
    respond(route, { error: "Unavailable" }, 500),
  );
  await page.goto("/match/demo");

  const healthResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/api/health"),
  );
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await healthResponse;
  await expect(page.locator(".offline-banner")).toHaveCount(0);
});

test("keyboard navigation exposes a visible focus indicator", async ({
  page,
}) => {
  await mockMatchApi(page, () => 100);
  await page.routeWebSocket("**/ws?*", () => {});
  await page.goto("/match/demo");

  await page.keyboard.press("Tab");
  const focus = await page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) return null;
    const style = getComputedStyle(element);
    return {
      tag: element.tagName,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });
  expect(focus?.tag).toMatch(/^(A|BUTTON)$/);
  expect(focus?.outlineStyle).not.toBe("none");
  expect(focus?.outlineWidth).not.toBe("0px");
});

test("AI commentary fills in after each ball arrives", async ({ page }) => {
  await mockMatchApi(page, () => 100);
  await page.routeWebSocket("**/ws?*", (socket) => {
    setTimeout(
      () =>
        socket.send(
          JSON.stringify({ ...ball(1, 4), over: 0, ball_in_over: 1 }),
        ),
      100,
    );
    setTimeout(
      () =>
        socket.send(
          JSON.stringify({
            type: "commentary",
            seq: 1,
            text: "A crisp drive finds the boundary.",
          }),
        ),
      400,
    );
    setTimeout(
      () =>
        socket.send(
          JSON.stringify({ ...ball(2, 1), over: 0, ball_in_over: 2 }),
        ),
      550,
    );
    setTimeout(
      () =>
        socket.send(
          JSON.stringify({
            type: "commentary",
            seq: 2,
            text: "A quick single keeps the strike moving.",
          }),
        ),
      850,
    );
  });

  await page.goto("/match/demo");
  await expect(page.locator(".feed-item")).toHaveCount(1);
  await expect(
    page.locator(".feed-item").getByText("AI commentary is on the way"),
  ).toBeVisible();
  await expect(page.locator(".ai-commentary")).toHaveCount(1);
  await expect(page.locator(".feed-item")).toHaveCount(2);
  await expect(page.locator(".ai-commentary")).toHaveCount(2);
  await expect(page.locator(".ai-commentary").nth(0)).toContainText(
    "A crisp drive finds the boundary.",
  );
  await expect(page.locator(".ai-commentary").nth(1)).toContainText(
    "A quick single keeps the strike moving.",
  );
});

test("a prediction is shown as locked when its over starts", async ({
  page,
}) => {
  const predictions: Array<{
    id: string;
    innings: number;
    over: number;
    bucket: "6-10";
    points: null;
  }> = [];
  let sendFirstBall: (() => void) | undefined;
  await page.addInitScript(() => {
    localStorage.setItem("krikbuzz.token", "test-token");
    localStorage.setItem(
      "krikbuzz.user",
      JSON.stringify({
        id: "fan-1",
        email: "asha@example.com",
        name: "Asha",
        role: "fan",
      }),
    );
  });
  await mockMatchApi(page, () => 0);
  await page.route("**/api/matches/demo/scorecard", (route) =>
    respond(route, {
      match_id: "demo",
      innings: [{ ...innings(0), legal_balls: 0, overs: "0.0" }],
    }),
  );
  await page.route("**/api/matches/demo/predictions", async (route) => {
    if (route.request().method() === "POST") {
      const prediction = {
        id: "pick-1",
        innings: 1,
        over: 0,
        bucket: "6-10" as const,
        points: null,
      };
      predictions.push(prediction);
      await respond(route, { prediction }, 201);
    } else {
      await respond(route, { predictions });
    }
  });
  await page.routeWebSocket("**/ws?*", (socket) => {
    sendFirstBall = () =>
      socket.send(JSON.stringify({ ...ball(1, 1), over: 0, ball_in_over: 1 }));
  });

  await page.goto("/match/demo");
  await expect(page.locator(".prediction-countdown")).toContainText("OVER 1");
  await page.getByRole("button", { name: "6-10 runs" }).click();
  await page.getByRole("button", { name: "Lock in my pick" }).click();
  await expect(page.locator(".pick-confirmation")).toContainText(
    "Your pick is in",
  );
  expect(sendFirstBall).toBeDefined();
  sendFirstBall?.();

  const lockedPick = page.locator(".pick-locked");
  await expect(lockedPick).toContainText(
    "Over 1 started — your pick is locked",
  );
  await expect(lockedPick).toContainText("6-10 runs");
  await expect(page.locator(".prediction-countdown")).toContainText("OVER 2");
});

test("fan chat messages appear in both open tabs", async ({ page }) => {
  const context = page.context();
  const secondTab = await context.newPage();
  const sockets: WebSocketRoute[] = [];
  const trackSocket = (socket: WebSocketRoute) => {
    sockets.push(socket);
    socket.onClose(() => {
      const index = sockets.indexOf(socket);
      if (index >= 0) sockets.splice(index, 1);
    });
  };
  const message = {
    id: "chat-1",
    match_id: "demo",
    user_id: "fan-1",
    name: "Asha",
    text: "Across both tabs",
    created_at: new Date().toISOString(),
  };

  await context.addInitScript(() => {
    localStorage.setItem("krikbuzz.token", "test-token");
    localStorage.setItem(
      "krikbuzz.user",
      JSON.stringify({
        id: "fan-1",
        email: "asha@example.com",
        name: "Asha",
        role: "fan",
      }),
    );
  });
  await context.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/matches") {
      await respond(route, { matches: [match] });
    } else if (url.pathname === "/api/matches/demo/scorecard") {
      await respond(route, { match_id: "demo", innings: [innings(100)] });
    } else if (url.pathname === "/api/matches/demo/leaderboard") {
      await respond(route, { leaderboard: [] });
    } else if (url.pathname === "/api/matches/demo/chat") {
      if (route.request().method() === "POST") {
        for (const socket of sockets) {
          socket.send(JSON.stringify({ type: "chat", ...message }));
        }
        await respond(route, { message }, 201);
      } else {
        await respond(route, { messages: [] });
      }
    } else if (url.pathname === "/api/matches/demo/predictions") {
      await respond(route, { predictions: [] });
    } else {
      await respond(route, { error: "Not found" }, 404);
    }
  });
  await page.routeWebSocket("**/ws?*", trackSocket);
  await secondTab.routeWebSocket("**/ws?*", trackSocket);

  await Promise.all([page.goto("/match/demo"), secondTab.goto("/match/demo")]);
  await expect.poll(() => sockets.length).toBe(2);
  await page.getByLabel("Write a message to the fans").fill(message.text);
  await page.getByRole("button", { name: "Send message" }).click();

  await expect(secondTab.getByText(message.text)).toBeVisible();
  await expect(page.getByText(message.text)).toBeVisible();
});

test("a 20-second outage catches up every ball in sequence", async ({
  page,
}) => {
  test.setTimeout(45_000);
  const requestedSince: string[] = [];
  let activeSocket: WebSocketRoute | undefined;
  const eventBall = (seq: number) => ({
    ...ball(seq, seq % 4),
    over: Math.floor((seq - 1) / 6),
    ball_in_over: ((seq - 1) % 6) + 1,
  });

  await mockMatchApi(page, () => 100);
  await page.routeWebSocket("**/ws?*", (socket) => {
    activeSocket = socket;
    const since = new URL(socket.url()).searchParams.get("since") ?? "";
    requestedSince.push(since);
    if (since === "0") {
      setTimeout(() => socket.send(JSON.stringify(eventBall(1))), 100);
    } else if (since === "1") {
      setTimeout(() => {
        for (const seq of [2, 3, 4, 4, 5, 6, 7]) {
          socket.send(JSON.stringify(eventBall(seq)));
        }
      }, 300);
    }
  });

  await page.goto("/match/demo");
  await expect(page.locator(".ball-strip .ball-chip")).toHaveCount(1);
  await page.evaluate(() => {
    const banner = document.querySelector(".connection-banner");
    if (!banner) throw new Error("Connection banner is missing");
    const observer = new MutationObserver(() => {
      if (banner.classList.contains("connection-reconnecting")) {
        banner.dataset.sawReconnect = "true";
      }
    });
    observer.observe(banner, { attributes: true, attributeFilter: ["class"] });
  });
  await page.context().setOffline(true);
  activeSocket?.close({ code: 1001, reason: "offline test" });
  await expect(page.locator(".connection-banner")).toContainText(
    "You’re offline",
  );
  await page.waitForTimeout(20_000);
  await page.context().setOffline(false);

  await expect(page.locator(".connection-banner")).toHaveAttribute(
    "data-saw-reconnect",
    "true",
  );
  await expect(page.locator(".connection-sequence")).toContainText(
    "UP TO BALL 7",
    { timeout: 10_000 },
  );
  const ballTitles = await page
    .locator(".ball-strip .ball-chip")
    .evaluateAll((balls) => balls.map((item) => item.getAttribute("title")));
  expect(ballTitles).toEqual(
    Array.from({ length: 7 }, (_, index) => `Ball ${index + 1}`),
  );
  expect(requestedSince).toContain("1");
});
