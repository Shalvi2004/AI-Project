export interface User {
  id: string;
  email: string;
  name: string;
  role: "fan" | "admin";
}

export interface Match {
  id: string;
  home_team: string;
  away_team: string;
  format: string;
  status: string;
}

export interface Ball {
  type: "ball";
  seq: number;
  innings: number;
  over: number;
  ball_in_over: number;
  batter: string;
  bowler: string;
  runs_bat: number;
  extra_type: string | null;
  extra_runs: number;
  is_legal: boolean;
  wicket_type: string | null;
  player_out: string | null;
  commentary?: string;
}

export interface CommentaryEvent {
  type: "commentary";
  seq: number;
  text: string;
}

export interface ChatMessage {
  type: "chat";
  id: string;
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: string;
}

export interface LeaderboardEntry {
  user_id: string;
  name: string;
  points: number;
  predictions: number;
}

export interface Batter {
  player: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strike_rate: number;
  is_out: boolean;
  dismissal: string | null;
}

export interface Bowler {
  player: string;
  legal_balls: number;
  overs: string;
  maidens: number;
  runs_conceded: number;
  wickets: number;
  wides: number;
  no_balls: number;
  economy: number;
}

export interface Innings {
  innings: number;
  runs: number;
  wickets: number;
  legal_balls: number;
  overs: string;
  run_rate: number;
  current_batters: Batter[];
  batters: Batter[];
  current_bowler: Bowler | null;
  innings_over: boolean;
}

export interface Prediction {
  id: string;
  innings: number;
  over: number;
  bucket: "0-5" | "6-10" | "11+";
  points: number | null;
}

export type MatchEvent =
  | Ball
  | CommentaryEvent
  | ChatMessage
  | { type: "leaderboard" }
  | { type: "innings_summary"; innings: number; highlights: string[] };

const configuredApiUrl = import.meta.env.VITE_API_URL?.trim();
const apiBaseUrl =
  configuredApiUrl ||
  (import.meta.env.DEV ? "http://localhost:3000" : window.location.origin);

const requestUrl = (path: string) =>
  new URL(
    path,
    import.meta.env.DEV ? window.location.origin : apiBaseUrl,
  ).toString();

const cacheUpdateKey = "krikbuzz.match-data-updated-at";
const matchDataPath = /^\/api\/matches(?:\/[^/]+\/(?:scorecard|balls))?$/;
const apiReachableEvent = "krikbuzz:api-reachable";
const apiNetworkErrorEvent = "krikbuzz:api-network-error";
const authenticationRequiredEvent = "krikbuzz:authentication-required";
const tokenStorageKey = "krikbuzz.token";
const userStorageKey = "krikbuzz.user";

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

const recordMatchDataUpdate = (path: string, response: Response) => {
  if (!matchDataPath.test(new URL(path, window.location.origin).pathname)) {
    return;
  }

  const cachedAt = response.headers.get("X-Krikbuzz-Cached-At");
  const updatedAt =
    cachedAt ??
    (navigator.onLine
      ? new Date().toISOString()
      : window.localStorage.getItem(cacheUpdateKey));
  if (!updatedAt) return;
  window.localStorage.setItem(cacheUpdateKey, updatedAt);
  window.dispatchEvent(
    new CustomEvent("krikbuzz:match-data-updated", {
      detail: updatedAt,
    }),
  );
};

export const matchSocketUrl = (matchId: string, lastSeq: number) => {
  const configuredWsUrl = import.meta.env.VITE_WS_URL?.trim();
  const defaultWsUrl = import.meta.env.DEV
    ? "ws://localhost:3000/ws"
    : `${window.location.origin}/ws`;
  const url = new URL(configuredWsUrl || defaultWsUrl, window.location.href);

  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (window.location.protocol === "https:" && url.protocol === "ws:") {
    url.protocol = "wss:";
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("VITE_WS_URL must use ws:// or wss://.");
  }
  if (url.pathname === "/") url.pathname = "/ws";
  if (url.pathname !== "/ws") {
    throw new Error("VITE_WS_URL must point to the /ws endpoint.");
  }

  url.searchParams.set("matchId", matchId);
  url.searchParams.set("since", String(lastSeq));
  return url;
};

export const apiRequest = async <T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> => {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(requestUrl(path), { ...options, headers });
  } catch (error) {
    if (error instanceof TypeError) {
      window.dispatchEvent(new Event(apiNetworkErrorEvent));
    }
    throw error;
  }
  if (response.status === 401) {
    const hadSession =
      headers.has("Authorization") ||
      Boolean(window.localStorage.getItem(tokenStorageKey));
    window.localStorage.removeItem(tokenStorageKey);
    window.localStorage.removeItem(userStorageKey);
    window.dispatchEvent(
      new CustomEvent(authenticationRequiredEvent, {
        detail: { hadSession },
      }),
    );
  }
  window.dispatchEvent(new Event(apiReachableEvent));
  if (response.ok && (options.method ?? "GET").toUpperCase() === "GET") {
    recordMatchDataUpdate(path, response);
  }
  const responseText = await response.text();
  let payload: unknown;
  if (responseText) {
    try {
      payload = JSON.parse(responseText);
    } catch (error) {
      if (response.ok) {
        throw new Error("The server returned an invalid response.", {
          cause: error,
        });
      }
    }
  }
  if (!response.ok) {
    const body =
      typeof payload === "object" && payload !== null ? payload : undefined;
    const code =
      body && "error" in body && typeof body.error === "string"
        ? body.error
        : undefined;
    const reason =
      body && "reason" in body && typeof body.reason === "string"
        ? body.reason
        : undefined;
    const message = code ?? `Request failed (${response.status})`;
    throw new ApiRequestError(message, response.status, code, reason);
  }
  if (payload === undefined) {
    throw new Error("The server returned an empty response.");
  }
  return payload as T;
};
