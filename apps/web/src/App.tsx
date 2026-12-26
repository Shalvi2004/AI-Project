import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useRegisterSW } from "virtual:pwa-register/react";
import {
  ApiRequestError,
  apiRequest,
  type Ball,
  type ChatMessage,
  type Innings,
  type LeaderboardEntry,
  type Match,
  type Prediction,
  type User,
} from "./api.js";
import { useMatchSocket } from "./useMatchSocket.js";
import { WicketNotificationsToggle } from "./WicketNotificationsToggle.js";

type Screen =
  | { name: "matches" }
  | { name: "match"; id: string }
  | { name: "auth"; mode: "login" | "signup" }
  | { name: "admin" };

const routeFromLocation = (): Screen => {
  const path = window.location.pathname;
  const match = path.match(/^\/match\/([^/]+)$/);
  if (match) return { name: "match", id: decodeURIComponent(match[1]) };
  if (path === "/login") return { name: "auth", mode: "login" };
  if (path === "/signup") return { name: "auth", mode: "signup" };
  if (path === "/admin") return { name: "admin" };
  return { name: "matches" };
};

const navigateTo = (screen: Screen, onChange: (screen: Screen) => void) => {
  const path =
    screen.name === "match"
      ? `/match/${encodeURIComponent(screen.id)}`
      : screen.name === "auth"
        ? `/${screen.mode}`
        : screen.name === "admin"
          ? "/admin"
          : "/";
  window.history.pushState({}, "", path);
  onChange(screen);
  window.scrollTo({ top: 0, behavior: "smooth" });
};

const iconPaths: Record<string, string> = {
  home: "M3 10.5 12 3l9 7.5M5.5 9v11h13V9M9 20v-6h6v6",
  cricket:
    "M4 20 17.5 6.5M14 4l6 6M3 21l3-1 1-3-3-3-3 3 2 4ZM12 10l2 2M9 13l2 2",
  chart: "M4 19V5m0 14h17M8 15l4-4 3 2 5-7",
  chat: "M4 5.5h16v11H9l-5 4v-15ZM8 10h8M8 13h5",
  spark:
    "m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 11v1a7 7 0 0 1-14 0v-1m7 8v3m-4 0h8",
  volume: "M11 5 6 9H3v6h3l5 4V5Zm4 4a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12",
  mute: "M11 5 6 9H3v6h3l5 4V5Zm5 4 5 6m0-6-5 6",
  lock: "M6 10V7a6 6 0 0 1 12 0v3m-13 0h14v11H5V10Zm7 4v3",
  settings:
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5v2m0 14v2m9-9h-2M5 12H3m15.4-6.4-1.4 1.4M7 17l-1.4 1.4m12.8 0L17 17M7 7 5.6 5.6",
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={iconPaths[name] ?? iconPaths.cricket} />
    </svg>
  );
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: { transcript: string };
}

interface SpeechRecognitionEventLike extends Event {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

function Brand() {
  return (
    <span className="brand-lockup">
      <span className="brand-mark" aria-hidden="true">
        <Icon name="cricket" size={21} />
      </span>
      <span className="brand-name">
        krik<span>buzz</span>
      </span>
    </span>
  );
}

function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="skeleton-stack" aria-label="Loading" role="status">
      <span className="sr-only">Loading content</span>
      {Array.from({ length: rows }, (_, index) => (
        <span className="skeleton-line" key={index} />
      ))}
    </div>
  );
}

function LoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="inline-error" role="alert">
      <span>{message}</span>
      <button className="text-button" onClick={onRetry} type="button">
        Try again
      </button>
    </div>
  );
}

function App() {
  const [screen, setScreen] = useState<Screen>(routeFromLocation);
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [lastApiRequestFailed, setLastApiRequestFailed] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);
  const isOffline = !browserOnline && !socketConnected && lastApiRequestFailed;
  const [lastDataUpdate, setLastDataUpdate] = useState<string | null>(() =>
    window.localStorage.getItem("krikbuzz.match-data-updated-at"),
  );
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const [user, setUser] = useState<User | null>(() => {
    try {
      const stored = window.localStorage.getItem("krikbuzz.user");
      return stored ? (JSON.parse(stored) as User) : null;
    } catch {
      return null;
    }
  });
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(() =>
    window.localStorage.getItem("krikbuzz.token"),
  );
  const [matches, setMatches] = useState<Match[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesError, setMatchesError] = useState<string | null>(null);
  const [matchesAttempt, setMatchesAttempt] = useState(0);

  const loadMatches = useCallback(async () => {
    setMatchesLoading(true);
    setMatchesError(null);
    try {
      const result = await apiRequest<{ matches: Match[] }>("/api/matches");
      setMatches(result.matches);
    } catch (error) {
      setMatchesError(
        error instanceof Error ? error.message : "Could not load matches.",
      );
    } finally {
      setMatchesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMatches();
  }, [loadMatches, matchesAttempt]);

  useEffect(() => {
    const handlePopState = () => setScreen(routeFromLocation());
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    const updateOnlineStatus = () => setBrowserOnline(navigator.onLine);
    const updateDataTimestamp = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (detail) setLastDataUpdate(detail);
    };
    const markApiReachable = () => setLastApiRequestFailed(false);
    const markApiNetworkError = () => setLastApiRequestFailed(true);
    const updateSocketConnectivity = (event: Event) => {
      setSocketConnected((event as CustomEvent<boolean>).detail === true);
    };
    const handleAuthenticationRequired = (event: Event) => {
      const detail = (event as CustomEvent<{ hadSession: boolean }>).detail;
      if (!detail?.hadSession) return;
      setToken(null);
      setUser(null);
      setAuthNotice("Your session expired. Please sign in again.");
      window.history.replaceState({}, "", "/login");
      setScreen({ name: "auth", mode: "login" });
    };
    const checkApiHealth = () => {
      void apiRequest<{ status: string }>("/api/health").catch(() => {});
    };
    const handleOnline = () => {
      updateOnlineStatus();
      checkApiHealth();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") checkApiHealth();
    };
    const healthCheckTimer = window.setInterval(checkApiHealth, 15_000);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", updateOnlineStatus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("krikbuzz:api-reachable", markApiReachable);
    window.addEventListener("krikbuzz:api-network-error", markApiNetworkError);
    window.addEventListener(
      "krikbuzz:websocket-connectivity",
      updateSocketConnectivity,
    );
    window.addEventListener(
      "krikbuzz:authentication-required",
      handleAuthenticationRequired,
    );
    window.addEventListener("krikbuzz:match-data-updated", updateDataTimestamp);
    return () => {
      window.clearInterval(healthCheckTimer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", updateOnlineStatus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("krikbuzz:api-reachable", markApiReachable);
      window.removeEventListener(
        "krikbuzz:api-network-error",
        markApiNetworkError,
      );
      window.removeEventListener(
        "krikbuzz:websocket-connectivity",
        updateSocketConnectivity,
      );
      window.removeEventListener(
        "krikbuzz:authentication-required",
        handleAuthenticationRequired,
      );
      window.removeEventListener(
        "krikbuzz:match-data-updated",
        updateDataTimestamp,
      );
    };
  }, []);

  const navigate = useCallback((next: Screen) => {
    setAuthNotice(null);
    navigateTo(next, setScreen);
  }, []);
  const signOut = () => {
    window.localStorage.removeItem("krikbuzz.token");
    window.localStorage.removeItem("krikbuzz.user");
    setToken(null);
    setUser(null);
    navigate({ name: "matches" });
  };
  const handleAuthenticated = (nextToken: string, nextUser: User) => {
    setAuthNotice(null);
    window.localStorage.setItem("krikbuzz.token", nextToken);
    window.localStorage.setItem("krikbuzz.user", JSON.stringify(nextUser));
    setToken(nextToken);
    setUser(nextUser);
    navigate({ name: "matches" });
  };
  const currentMatch =
    screen.name === "match"
      ? matches.find((match) => match.id === screen.id)
      : undefined;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      {isOffline && (
        <div className="offline-banner" role="status">
          <span>Offline: showing the last known score</span>
          <span>
            {lastDataUpdate
              ? `Last updated ${new Date(lastDataUpdate).toLocaleString()}`
              : "No cached score available yet"}
          </span>
        </div>
      )}
      {needRefresh && (
        <div className="update-banner" role="status">
          <span>A new version of Krikbuzz is available.</span>
          <button
            className="update-button"
            onClick={() => void updateServiceWorker(true)}
            type="button"
          >
            Update
          </button>
          <button
            className="update-dismiss"
            onClick={() => setNeedRefresh(false)}
            type="button"
            aria-label="Dismiss update prompt"
          >
            Later
          </button>
        </div>
      )}
      <header className="topbar">
        <button
          className="brand-button"
          type="button"
          aria-label="Krikbuzz home"
          onClick={() => navigate({ name: "matches" })}
        >
          <Brand />
        </button>
        <nav className="desktop-nav" aria-label="Main navigation">
          <button
            className={
              screen.name === "matches" ? "nav-link active" : "nav-link"
            }
            onClick={() => navigate({ name: "matches" })}
            type="button"
          >
            Matches
          </button>
          {user?.role === "admin" && (
            <button
              className={
                screen.name === "admin" ? "nav-link active" : "nav-link"
              }
              onClick={() => navigate({ name: "admin" })}
              type="button"
            >
              Simulator
            </button>
          )}
        </nav>
        <div className="topbar-actions">
          {user ? (
            <>
              <span className="user-chip" title={user.email}>
                <span className="avatar">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="user-name">{user.name}</span>
              </span>
              <button className="quiet-button" onClick={signOut} type="button">
                Sign out
              </button>
            </>
          ) : (
            <>
              <button
                className="quiet-button"
                onClick={() => navigate({ name: "auth", mode: "login" })}
                type="button"
              >
                Log in
              </button>
              <button
                className="small-primary"
                onClick={() => navigate({ name: "auth", mode: "signup" })}
                type="button"
              >
                Join free <Icon name="arrow" size={15} />
              </button>
            </>
          )}
        </div>
      </header>

      <main id="main-content" className="main-content">
        {screen.name === "auth" ? (
          <AuthScreen
            mode={screen.mode}
            onModeChange={(mode) => navigate({ name: "auth", mode })}
            onAuthenticated={handleAuthenticated}
            onBack={() => navigate({ name: "matches" })}
            notice={authNotice}
            onNoticeDismiss={() => setAuthNotice(null)}
          />
        ) : screen.name === "admin" ? (
          <AdminScreen
            token={token}
            user={user}
            onLogin={() => navigate({ name: "auth", mode: "login" })}
          />
        ) : screen.name === "match" ? (
          currentMatch ? (
            <MatchCentre
              match={currentMatch}
              token={token}
              user={user}
              onBack={() => navigate({ name: "matches" })}
              onLogin={() => navigate({ name: "auth", mode: "login" })}
            />
          ) : matchesLoading ? (
            <div className="content-frame">
              <Skeleton rows={6} />
            </div>
          ) : (
            <div className="content-frame">
              <div className="empty-state">
                <span className="empty-icon">
                  <Icon name="cricket" size={24} />
                </span>
                <h1>Match not found</h1>
                <p>This match may have ended or is no longer available.</p>
                <button
                  className="primary-button"
                  onClick={() => navigate({ name: "matches" })}
                  type="button"
                >
                  Browse matches
                </button>
              </div>
            </div>
          )
        ) : (
          <MatchList
            matches={matches}
            loading={matchesLoading}
            error={matchesError}
            onRetry={() => setMatchesAttempt((attempt) => attempt + 1)}
            onOpen={(id) => navigate({ name: "match", id })}
          />
        )}
      </main>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <button
          className={
            screen.name === "matches"
              ? "mobile-nav-item active"
              : "mobile-nav-item"
          }
          onClick={() => navigate({ name: "matches" })}
          type="button"
        >
          <Icon name="home" />
          <span>Home</span>
        </button>
        <button
          className={
            screen.name === "match"
              ? "mobile-nav-item active"
              : "mobile-nav-item"
          }
          onClick={() =>
            navigate({
              name: "match",
              id: currentMatch?.id ?? matches[0]?.id ?? "demo",
            })
          }
          type="button"
        >
          <Icon name="cricket" />
          <span>Live</span>
        </button>
        <button
          className="mobile-nav-item"
          onClick={() =>
            user ? signOut() : navigate({ name: "auth", mode: "login" })
          }
          type="button"
        >
          <span className="mobile-avatar">
            {user ? user.name.slice(0, 1).toUpperCase() : <Icon name="lock" />}
          </span>
          <span>{user ? "Account" : "Sign in"}</span>
        </button>
      </nav>
    </div>
  );
}

function MatchList({
  matches,
  loading,
  error,
  onRetry,
  onOpen,
}: {
  matches: Match[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="content-frame">
      <section className="page-intro">
        <div>
          <p className="eyebrow">THE GAME, AS IT HAPPENS</p>
          <h1>Every ball has a story.</h1>
          <p className="intro-copy">
            Follow the live action, make your call, and watch it unfold.
          </p>
        </div>
        <div className="intro-graphic" aria-hidden="true">
          <span className="orbit orbit-one" />
          <span className="orbit orbit-two" />
          <span className="intro-ball" />
          <span className="graphic-star">✳</span>
        </div>
      </section>

      <section className="match-list-section" aria-labelledby="matches-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">ON THE FIELD</p>
            <h2 id="matches-heading">Live matches</h2>
          </div>
          <span className="live-total">
            <span className="live-dot" />
            {matches.length} {matches.length === 1 ? "match" : "matches"}
          </span>
        </div>
        {loading ? (
          <div className="match-card-grid">
            <div className="match-card skeleton-card">
              <Skeleton rows={4} />
            </div>
            <div className="match-card skeleton-card">
              <Skeleton rows={4} />
            </div>
          </div>
        ) : error ? (
          <div className="state-card">
            <LoadError message={error} onRetry={onRetry} />
          </div>
        ) : matches.length === 0 ? (
          <div className="state-card empty-state compact-empty">
            <span className="empty-icon">
              <Icon name="cricket" size={24} />
            </span>
            <h3>No matches just yet</h3>
            <p>The next fixture will show up here as soon as play begins.</p>
            <button
              className="secondary-button"
              onClick={onRetry}
              type="button"
            >
              Refresh matches
            </button>
          </div>
        ) : (
          <div className="match-card-grid">
            {matches.map((match, index) => (
              <button
                className={`match-card match-card-${index % 3}`}
                key={match.id}
                onClick={() => onOpen(match.id)}
                type="button"
              >
                <span className="match-card-top">
                  <span className="match-format">{match.format}</span>
                  <span
                    className={
                      match.status.toLowerCase() === "live"
                        ? "match-status live-status"
                        : "match-status"
                    }
                  >
                    {match.status.toLowerCase() === "live" && (
                      <span className="live-dot" />
                    )}
                    {match.status}
                  </span>
                </span>
                <span className="teams-stack">
                  <span className="team-row">
                    <span className="team-crest">
                      {teamInitials(match.home_team)}
                    </span>
                    <span className="team-name">{match.home_team}</span>
                  </span>
                  <span className="team-row">
                    <span className="team-crest alt-crest">
                      {teamInitials(match.away_team)}
                    </span>
                    <span className="team-name">{match.away_team}</span>
                  </span>
                </span>
                <span className="match-card-bottom">
                  <span>Tap to enter match centre</span>
                  <span className="round-arrow">
                    <Icon name="arrow" size={17} />
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
      <footer className="page-footer">
        <span>Built for the love of the game.</span>
        <span>Live cricket. Better together.</span>
      </footer>
    </div>
  );
}

function teamInitials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

function AuthScreen({
  mode,
  onModeChange,
  onAuthenticated,
  onBack,
  notice,
  onNoticeDismiss,
}: {
  mode: "login" | "signup";
  onModeChange: (mode: "login" | "signup") => void;
  onAuthenticated: (token: string, user: User) => void;
  onBack: () => void;
  notice: string | null;
  onNoticeDismiss: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const isSignup = mode === "signup";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    onNoticeDismiss();
    setSubmitting(true);
    try {
      const result = await apiRequest<{ token: string; user: User }>(
        `/api/auth/${mode}`,
        {
          method: "POST",
          body: JSON.stringify(
            isSignup ? { name, email, password } : { email, password },
          ),
        },
      );
      onAuthenticated(result.token, result.user);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Authentication failed. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-layout">
      <section className="auth-promo" aria-label="Why join Krikbuzz">
        <button
          className="brand-button auth-brand"
          type="button"
          onClick={onBack}
        >
          <Brand />
        </button>
        <div className="promo-copy">
          <p className="eyebrow">YOUR SEAT IS WAITING</p>
          <h1>The best seat in cricket is right here.</h1>
          <p>
            Follow every delivery, back your instincts, and share the moment
            with fans everywhere.
          </p>
        </div>
        <div className="promo-score" aria-label="Sample match score">
          <span className="mini-score-tag">
            <span className="live-dot" /> MATCH DAY
          </span>
          <span className="mini-score-numbers">
            184<span>/4</span>
          </span>
          <span className="mini-score-detail">INDIA · 18.2 OVERS</span>
          <div className="mini-balls" aria-hidden="true">
            <span>1</span>
            <span>4</span>
            <span>•</span>
            <span className="mini-six">6</span>
            <span>0</span>
            <span>2</span>
          </div>
        </div>
        <span className="promo-footnote">THE GAME IS BETTER TOGETHER</span>
      </section>
      <section className="auth-panel">
        <button className="back-link" onClick={onBack} type="button">
          <span aria-hidden="true">←</span> Back to matches
        </button>
        <div className="auth-form-wrap">
          <div className="auth-heading">
            <span className="auth-icon">
              <Icon name={isSignup ? "spark" : "home"} size={20} />
            </span>
            <p className="eyebrow">
              {isSignup ? "JOIN THE CROWD" : "WELCOME BACK"}
            </p>
            <h2>
              {isSignup ? "Create your account" : "Good to have you back."}
            </h2>
            <p>
              {isSignup
                ? "Your matchday starts here."
                : "Sign in to pick up where you left off."}
            </p>
          </div>
          {notice && !error && (
            <div className="form-error" role="alert">
              {notice}
            </div>
          )}
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          <form className="auth-form" onSubmit={submit}>
            {isSignup && (
              <label className="field-label">
                Your name
                <input
                  autoComplete="name"
                  name="name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g. Alex Morgan"
                  required
                  value={name}
                />
              </label>
            )}
            <label className="field-label">
              Email address
              <input
                autoComplete="email"
                name="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                required
                type="email"
                value={email}
              />
            </label>
            <label className="field-label">
              Password
              <input
                autoComplete={isSignup ? "new-password" : "current-password"}
                minLength={isSignup ? 8 : 1}
                name="password"
                onChange={(event) => setPassword(event.target.value)}
                placeholder={
                  isSignup ? "At least 8 characters" : "Your password"
                }
                required
                type="password"
                value={password}
              />
            </label>
            <button
              className="primary-button full-width"
              disabled={submitting}
              type="submit"
            >
              {submitting
                ? "One moment…"
                : isSignup
                  ? "Create account"
                  : "Log in"}
              {!submitting && <Icon name="arrow" size={17} />}
            </button>
          </form>
          <p className="auth-switch">
            {isSignup ? "Already part of the crowd?" : "New to Krikbuzz?"}{" "}
            <button
              onClick={() => onModeChange(isSignup ? "login" : "signup")}
              type="button"
            >
              {isSignup ? "Log in" : "Create an account"}
            </button>
          </p>
          <p className="auth-terms">
            By continuing, you agree to keep the game welcoming for everyone.
          </p>
        </div>
      </section>
    </div>
  );
}

function MatchCentre({
  match,
  token,
  user,
  onBack,
  onLogin,
}: {
  match: Match;
  token: string | null;
  user: User | null;
  onBack: () => void;
  onLogin: () => void;
}) {
  const {
    events,
    status,
    lastSeq,
    retry: retrySocket,
  } = useMatchSocket(match.id);
  const [innings, setInnings] = useState<Innings | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [scoreLoading, setScoreLoading] = useState(true);
  const [scoreAttempt, setScoreAttempt] = useState(0);
  const [cachedBalls, setCachedBalls] = useState<Ball[]>([]);
  const [ballsError, setBallsError] = useState<string | null>(null);
  const [ballsLoading, setBallsLoading] = useState(true);
  const [ballsAttempt, setBallsAttempt] = useState(0);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [leaderboardAttempt, setLeaderboardAttempt] = useState(0);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatLoadError, setChatLoadError] = useState<string | null>(null);
  const [chatSendError, setChatSendError] = useState<string | null>(null);
  const [chatSendBlocked, setChatSendBlocked] = useState(false);
  const [chatAttempt, setChatAttempt] = useState(0);
  const [chatText, setChatText] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [predictionLoading, setPredictionLoading] = useState(Boolean(token));
  const [predictionLoadError, setPredictionLoadError] = useState<string | null>(
    null,
  );
  const [predictionSubmitError, setPredictionSubmitError] = useState<
    string | null
  >(null);
  const [predictionAttempt, setPredictionAttempt] = useState(0);
  const [selectedBucket, setSelectedBucket] = useState<
    Prediction["bucket"] | null
  >(null);
  const [predictionSending, setPredictionSending] = useState(false);
  const [askQuestion, setAskQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const [speechStatus, setSpeechStatus] = useState("");
  const [speechMuted, setSpeechMuted] = useState(true);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const [secondsToNextBall, setSecondsToNextBall] = useState(3);

  useEffect(() => {
    let active = true;
    setScoreLoading(true);
    setScoreError(null);
    apiRequest<{ innings: Innings[] }>(`/api/matches/${match.id}/scorecard`)
      .then((result) => {
        if (active) setInnings(result.innings.at(-1) ?? null);
      })
      .catch((error: unknown) => {
        if (active)
          setScoreError(
            error instanceof Error ? error.message : "Scorecard unavailable.",
          );
      })
      .finally(() => {
        if (active) setScoreLoading(false);
      });
    return () => {
      active = false;
    };
  }, [match.id, lastSeq, scoreAttempt]);

  useEffect(() => {
    let active = true;
    setBallsLoading(true);
    setBallsError(null);
    apiRequest<{ balls: Omit<Ball, "type">[] }>(
      `/api/matches/${match.id}/balls?since=0`,
    )
      .then((result) => {
        if (active) {
          setCachedBalls(
            result.balls.map((ball) => ({ ...ball, type: "ball" })),
          );
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setBallsError(
            error instanceof Error ? error.message : "Ball feed unavailable.",
          );
        }
      })
      .finally(() => {
        if (active) setBallsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [match.id, ballsAttempt]);

  useEffect(() => {
    let active = true;
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    apiRequest<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${match.id}/leaderboard`,
    )
      .then((result) => {
        if (active) setLeaderboard(result.leaderboard);
      })
      .catch((error: unknown) => {
        if (active)
          setLeaderboardError(
            error instanceof Error ? error.message : "Leaderboard unavailable.",
          );
      })
      .finally(() => {
        if (active) setLeaderboardLoading(false);
      });
    return () => {
      active = false;
    };
  }, [match.id, leaderboardAttempt]);

  useEffect(() => {
    let active = true;
    setChatLoading(true);
    setChatLoadError(null);
    apiRequest<{ messages: ChatMessage[] }>(`/api/matches/${match.id}/chat`)
      .then((result) => {
        if (active) {
          setChat((current) => {
            const messages = new Map(
              [...result.messages, ...current].map((message) => [
                message.id,
                message,
              ]),
            );
            return [...messages.values()].slice(-40);
          });
        }
      })
      .catch((error: unknown) => {
        if (active)
          setChatLoadError(
            error instanceof Error ? error.message : "Fan chat unavailable.",
          );
      })
      .finally(() => {
        if (active) setChatLoading(false);
      });
    return () => {
      active = false;
    };
  }, [match.id, chatAttempt]);

  useEffect(() => {
    if (!token) {
      setPredictions([]);
      setPredictionLoading(false);
      setPredictionLoadError(null);
      return;
    }
    let active = true;
    setPredictionLoading(true);
    setPredictionLoadError(null);
    apiRequest<{ predictions: Prediction[] }>(
      `/api/matches/${match.id}/predictions`,
      {},
      token,
    )
      .then((result) => {
        if (active) setPredictions(result.predictions);
      })
      .catch((error: unknown) => {
        if (active)
          setPredictionLoadError(
            error instanceof Error ? error.message : "Predictions unavailable.",
          );
      })
      .finally(() => {
        if (active) setPredictionLoading(false);
      });
    return () => {
      active = false;
    };
  }, [match.id, token, predictionAttempt]);

  useEffect(() => {
    const latest = events[0];
    if (latest?.type === "chat") {
      setChat((current) =>
        current.some((message) => message.id === latest.id)
          ? current
          : [...current, latest].slice(-40),
      );
    } else if (latest?.type === "leaderboard") {
      setLeaderboardAttempt((attempt) => attempt + 1);
    }
  }, [events]);

  useEffect(() => {
    if (status !== "live") {
      setSecondsToNextBall(0);
      return;
    }
    setSecondsToNextBall(3);
    const timer = window.setInterval(() => {
      setSecondsToNextBall((remaining) => (remaining <= 1 ? 3 : remaining - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lastSeq, status]);

  const latestBall = events.find(
    (event): event is Ball => event.type === "ball",
  );
  const predictionInnings = latestBall?.innings ?? innings?.innings ?? 1;
  const predictionOver = latestBall ? latestBall.over + 1 : 0;
  const myPick = predictions.find(
    (prediction) =>
      prediction.innings === predictionInnings &&
      prediction.over === predictionOver,
  );
  const lockedPick = latestBall
    ? predictions.find(
        (prediction) =>
          prediction.innings === latestBall.innings &&
          prediction.over === latestBall.over,
      )
    : undefined;
  useEffect(() => {
    setSelectedBucket(null);
  }, [predictionInnings, predictionOver]);

  const ballsBySequence = new Map(
    cachedBalls.map((ball) => [ball.seq, ball] as const),
  );
  for (const event of events) {
    if (event.type === "ball") {
      const cached = ballsBySequence.get(event.seq);
      ballsBySequence.set(event.seq, {
        ...cached,
        ...event,
        commentary: event.commentary ?? cached?.commentary,
      });
    }
  }
  const recentBalls = [...ballsBySequence.values()]
    .sort((left, right) => right.seq - left.seq)
    .slice(0, 12);
  const feedBalls = [...recentBalls].reverse();
  const displayBatter = useMemo(() => {
    if (innings?.current_batters.length) return innings.current_batters;
    const latestBall = recentBalls[0];
    return latestBall
      ? [
          {
            player: latestBall.batter,
            runs: 0,
            balls: 0,
            fours: 0,
            sixes: 0,
            strike_rate: 0,
            is_out: false,
            dismissal: null,
          },
        ]
      : [];
  }, [innings, recentBalls]);

  const sendChat = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!token || !chatText.trim() || chatSending) return;
    setChatSending(true);
    setChatSendError(null);
    setChatSendBlocked(false);
    try {
      const result = await apiRequest<{ message: ChatMessage }>(
        `/api/matches/${match.id}/chat`,
        { method: "POST", body: JSON.stringify({ text: chatText.trim() }) },
        token,
      );
      setChat((current) =>
        current.some((message) => message.id === result.message.id)
          ? current
          : [...current, result.message].slice(-40),
      );
      setChatText("");
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 422) {
        setChatSendBlocked(true);
        setChatSendError(
          `Message blocked. ${error.reason ?? "Please keep chat respectful."}`,
        );
      } else {
        setChatSendError(
          error instanceof Error ? error.message : "Message could not be sent.",
        );
      }
    } finally {
      setChatSending(false);
    }
  };

  const submitPrediction = async () => {
    if (!token || !selectedBucket || predictionSending) return;
    setPredictionSending(true);
    setPredictionSubmitError(null);
    try {
      await apiRequest(
        `/api/matches/${match.id}/predictions`,
        {
          method: "POST",
          body: JSON.stringify({
            innings: predictionInnings,
            over: predictionOver,
            bucket: selectedBucket,
          }),
        },
        token,
      );
      setSelectedBucket(null);
      setPredictionAttempt((attempt) => attempt + 1);
    } catch (error) {
      setPredictionSubmitError(
        error instanceof Error
          ? error.message
          : "Your pick could not be saved.",
      );
    } finally {
      setPredictionSending(false);
    }
  };

  const askMatch = async (
    event?: FormEvent<HTMLFormElement>,
    question = askQuestion,
  ) => {
    event?.preventDefault();
    if (!question.trim() || asking) return;
    setAsking(true);
    setAskError(null);
    setAnswer(null);
    try {
      const result = await apiRequest<{ answer: string }>(
        `/api/matches/${match.id}/ask`,
        {
          method: "POST",
          body: JSON.stringify({ question: question.trim() }),
        },
      );
      setAnswer(result.answer);
    } catch (error) {
      setAskError(
        error instanceof Error ? error.message : "Could not get an answer.",
      );
    } finally {
      setAsking(false);
    }
  };

  const recognitionConstructor =
    window.SpeechRecognition ?? window.webkitSpeechRecognition;

  useEffect(
    () => () => {
      recognitionRef.current?.stop();
      window.speechSynthesis?.cancel();
    },
    [],
  );

  useEffect(() => {
    if (
      !answer ||
      speechMuted ||
      !("speechSynthesis" in window) ||
      typeof SpeechSynthesisUtterance === "undefined"
    ) {
      return;
    }

    const synthesis = window.speechSynthesis;
    synthesis.cancel();
    synthesis.speak(new SpeechSynthesisUtterance(answer));
    return () => synthesis.cancel();
  }, [answer, speechMuted]);

  const startVoiceQuestion = () => {
    if (!recognitionConstructor || listening || asking) return;
    setAskError(null);
    setSpeechStatus("Listening. Speak your question.");
    const recognition = new recognitionConstructor();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results)
        .filter((result) => result.isFinal)
        .map((result) => result[0].transcript)
        .join(" ")
        .trim();
      if (!transcript) return;
      setAskQuestion(transcript);
      setSpeechStatus("Question recognized. Getting an answer.");
      void askMatch(undefined, transcript);
      recognition.stop();
    };
    recognition.onerror = (event) => {
      const message =
        event.error === "not-allowed" || event.error === "service-not-allowed"
          ? "Microphone access was denied. Allow microphone access and try again."
          : event.error === "no-speech"
            ? "No speech was heard. Please try speaking again."
            : event.error === "network"
              ? "Voice recognition is unavailable due to a network problem. Please try again."
              : "Voice recognition couldn’t start. Please try again.";
      setSpeechStatus(message);
      setListening(false);
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  return (
    <div className="content-frame match-centre">
      <div className="match-breadcrumb">
        <button className="back-link" onClick={onBack} type="button">
          <span aria-hidden="true">←</span> All matches
        </button>
        <span className="breadcrumb-divider">/</span>
        <span>{match.format} · Match centre</span>
      </div>

      <div className={`connection-banner connection-${status}`} role="status">
        <span className="connection-indicator" />
        <span className="connection-label">
          {status === "live"
            ? "You’re on the live feed"
            : status === "reconnecting"
              ? "Reconnecting to live feed…"
              : "You’re offline"}
        </span>
        <span className="connection-sequence">
          {status === "live" && lastSeq > 0
            ? `UP TO BALL ${lastSeq}`
            : status === "offline"
              ? "SCORES MAY BE OUT OF DATE"
              : "CATCHING UP"}
        </span>
      </div>

      <div className="match-title-row">
        <div>
          <p className="eyebrow">{match.format} · THE LIVE MATCH CENTRE</p>
          <h1>
            {match.home_team} <span>vs</span> {match.away_team}
          </h1>
        </div>
        <span className="live-badge">
          <span className="live-dot" /> LIVE NOW
        </span>
      </div>

      <WicketNotificationsToggle matchId={match.id} token={token} />

      <div className="centre-grid">
        <div className="centre-main-column">
          <section className="scoreboard-panel" aria-labelledby="score-heading">
            <div className="scoreboard-topline">
              <span className="score-match-meta">
                {match.home_team} · INNINGS {innings?.innings ?? 1}
              </span>
              <span className="live-label">
                <span className="live-dot" /> LIVE SCORE
              </span>
            </div>
            {scoreError ? (
              <div className="score-error">
                <LoadError
                  message={scoreError}
                  onRetry={() => setScoreAttempt((attempt) => attempt + 1)}
                />
              </div>
            ) : scoreLoading && !innings ? (
              <div className="score-skeleton">
                <Skeleton rows={3} />
              </div>
            ) : (
              <div className="score-main" aria-live="polite" aria-atomic="true">
                <div className="score-primary">
                  <p id="score-heading" className="team-score-label">
                    {innings?.innings === 2 ? match.away_team : match.home_team}
                  </p>
                  <div className="score-numbers">
                    <strong>
                      {innings?.runs ?? 0}
                      <span>/</span>
                      {innings?.wickets ?? 0}
                    </strong>
                    <span className="score-overs">
                      {innings?.overs ?? "0.0"} <span>OVERS</span>
                    </span>
                  </div>
                  <p className="score-status">
                    {innings?.innings_over
                      ? "Innings complete"
                      : innings?.innings
                        ? "Batting"
                        : "Play is about to begin"}
                  </p>
                </div>
                <div className="score-stats">
                  <div>
                    <span>RUN RATE</span>
                    <strong>{(innings?.run_rate ?? 0).toFixed(2)}</strong>
                  </div>
                  <div>
                    <span>LAST BALL</span>
                    <strong>
                      {recentBalls[0] ? ballLabel(recentBalls[0]) : "—"}
                    </strong>
                  </div>
                </div>
              </div>
            )}
            <div className="score-divider" />
            <div className="player-stats">
              <div className="player-stat-head">
                <span>BATTERS</span>
                <span>R</span>
                <span>B</span>
                <span>SR</span>
              </div>
              {scoreLoading && !innings ? (
                <Skeleton rows={2} />
              ) : displayBatter.length ? (
                displayBatter.slice(0, 2).map((batter) => (
                  <div className="player-stat-row" key={batter.player}>
                    <span className="player-name">
                      {batter.player}
                      <span className="strike-indicator" title="At the crease">
                        ✦
                      </span>
                    </span>
                    <span>{batter.runs}</span>
                    <span>{batter.balls}</span>
                    <span>{batter.strike_rate.toFixed(1)}</span>
                  </div>
                ))
              ) : (
                <p className="subtle-empty">Waiting for the first delivery.</p>
              )}
              <div className="bowler-row">
                <span>
                  <span className="bowler-icon">◉</span>{" "}
                  {innings?.current_bowler?.player ??
                    recentBalls[0]?.bowler ??
                    "Bowler to be confirmed"}
                </span>
                <span>
                  {innings?.current_bowler
                    ? `${innings.current_bowler.overs} · ${innings.current_bowler.runs_conceded}/${innings.current_bowler.wickets}`
                    : "—"}
                </span>
              </div>
            </div>
          </section>

          <section className="panel feed-panel" aria-labelledby="feed-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">THE ACTION, BALL BY BALL</p>
                <h2 id="feed-heading">The over</h2>
              </div>
              <span className="feed-live-tag">
                <span className="live-dot" /> UPDATING
              </span>
            </div>
            <div className="ball-strip" aria-label="Recent deliveries">
              {feedBalls.length ? (
                feedBalls.map((ball) => (
                  <span
                    className={`ball-chip ${ballColor(ball)}`}
                    key={ball.seq}
                    title={`Ball ${ball.seq}`}
                  >
                    {ballLabel(ball)}
                  </span>
                ))
              ) : (
                <span className="feed-placeholder">
                  The first ball is just around the corner
                </span>
              )}
            </div>
            <div
              className="feed-list"
              aria-live="polite"
              aria-relevant="additions text"
            >
              {recentBalls.length ? (
                <>
                  {feedBalls.slice(-5).map((ball) => (
                    <article className="feed-item" key={ball.seq}>
                      <span className={`feed-ball ${ballColor(ball)}`}>
                        {ballLabel(ball)}
                      </span>
                      <div className="feed-copy">
                        <p>
                          <strong>{ball.batter}</strong> ·{" "}
                          {deliveryDescription(ball)}
                        </p>
                        <span>
                          {ball.innings}.{ball.over}.{ball.ball_in_over} ·{" "}
                          {ball.bowler}
                        </span>
                        {ball.commentary ? (
                          <p className="ai-commentary">
                            <Icon name="spark" size={14} /> {ball.commentary}
                          </p>
                        ) : (
                          <p className="commentary-pending">
                            <span className="tiny-spark">✳</span> AI commentary
                            is on the way
                          </p>
                        )}
                      </div>
                    </article>
                  ))}
                  {status === "offline" && (
                    <LoadError
                      message="The live feed is unavailable."
                      onRetry={retrySocket}
                    />
                  )}
                </>
              ) : ballsLoading || status === "reconnecting" ? (
                <Skeleton rows={3} />
              ) : ballsError || status === "offline" ? (
                <LoadError
                  message={ballsError ?? "The live feed is unavailable."}
                  onRetry={() => {
                    setBallsAttempt((attempt) => attempt + 1);
                    retrySocket();
                  }}
                />
              ) : (
                <div className="feed-empty">
                  <span className="empty-icon small">
                    <Icon name="cricket" size={18} />
                  </span>
                  <span>
                    Deliveries and AI insights will appear here as the match
                    unfolds.
                  </span>
                </div>
              )}
            </div>
          </section>

          <section className="panel chat-panel" aria-labelledby="chat-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">THE CROWD IS IN</p>
                <h2 id="chat-heading">
                  Fan chat <span className="chat-count">{chat.length}</span>
                </h2>
              </div>
              <span className="chat-open-label">
                <span className="live-dot" /> OPEN CHAT
              </span>
            </div>
            <div
              className="chat-messages"
              aria-live="polite"
              aria-relevant="additions"
            >
              {chatLoading && !chat.length ? (
                <Skeleton rows={3} />
              ) : (
                chat.slice(-5).map((message) => (
                  <article className="chat-message" key={message.id}>
                    <span className="chat-avatar">
                      {message.name.slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <strong>{message.name}</strong>
                      <p>{message.text}</p>
                    </div>
                    <time>{formatTime(message.created_at)}</time>
                  </article>
                ))
              )}
              {!chat.length && !chatLoading && !chatLoadError && (
                <p className="chat-empty">
                  Be the first to react to the match.
                </p>
              )}
              {chatLoadError && (
                <LoadError
                  message={chatLoadError}
                  onRetry={() => setChatAttempt((attempt) => attempt + 1)}
                />
              )}
            </div>
            {user ? (
              <form
                className="chat-compose"
                onSubmit={(event) => void sendChat(event)}
              >
                <label className="sr-only" htmlFor="chat-message">
                  Write a message to the fans
                </label>
                <input
                  id="chat-message"
                  maxLength={1000}
                  onChange={(event) => setChatText(event.target.value)}
                  placeholder="Add to the conversation…"
                  value={chatText}
                />
                <button
                  aria-label="Send message"
                  className="send-button"
                  disabled={!chatText.trim() || chatSending}
                  type="submit"
                >
                  <Icon name="arrow" size={17} />
                </button>
              </form>
            ) : (
              <button className="chat-signin" onClick={onLogin} type="button">
                Sign in to join the conversation <Icon name="arrow" size={16} />
              </button>
            )}
            {chatSendError &&
              (chatSendBlocked ? (
                <p className="inline-error" role="alert" aria-live="assertive">
                  {chatSendError}
                </p>
              ) : (
                <LoadError
                  message={chatSendError}
                  onRetry={() => void sendChat()}
                />
              ))}
          </section>
        </div>

        <aside className="centre-side-column">
          <section
            className="panel prediction-panel"
            aria-labelledby="prediction-heading"
          >
            <div className="panel-heading compact-heading">
              <div>
                <p className="eyebrow">TRUST YOUR GUT</p>
                <h2 id="prediction-heading">Predict the over</h2>
              </div>
              <span className="prediction-icon">
                <Icon name="chart" size={18} />
              </span>
            </div>
            <div className="prediction-countdown">
              <span className="countdown-pulse" />
              <span>
                OVER {predictionOver + 1} · INNINGS {predictionInnings}
              </span>
              <span className="countdown-label">
                {status === "live"
                  ? `NEXT BALL ${String(secondsToNextBall).padStart(2, "0")}s`
                  : "PICK NOW"}
              </span>
            </div>
            {lockedPick && (
              <div className="pick-confirmation pick-locked" role="status">
                <span className="pick-check">✓</span>
                <div>
                  <strong>
                    Over {lockedPick.over + 1} started — your pick is locked
                  </strong>
                  <span>{lockedPick.bucket} runs</span>
                </div>
                <span className="lock-icon">
                  <Icon name="lock" size={15} />
                </span>
              </div>
            )}
            {predictionLoading ? (
              <Skeleton rows={2} />
            ) : predictionLoadError ? (
              <LoadError
                message={predictionLoadError}
                onRetry={() => setPredictionAttempt((attempt) => attempt + 1)}
              />
            ) : myPick ? (
              <div className="pick-confirmation" role="status">
                <span className="pick-check">✓</span>
                <div>
                  <strong>Your pick is in</strong>
                  <span>
                    {myPick.bucket} runs · Over {myPick.over + 1}
                  </span>
                </div>
                <span className="lock-icon">
                  <Icon name="lock" size={15} />
                </span>
              </div>
            ) : token ? (
              <>
                <p className="prediction-empty">
                  No pick yet. Choose a run range for the next over.
                </p>
                <fieldset
                  className="prediction-options"
                  disabled={predictionSending || innings?.innings_over}
                >
                  <legend className="sr-only">Select a runs prediction</legend>
                  {(["0-5", "6-10", "11+"] as const).map((bucket) => (
                    <button
                      aria-pressed={selectedBucket === bucket}
                      className={
                        selectedBucket === bucket
                          ? "prediction-option selected"
                          : "prediction-option"
                      }
                      key={bucket}
                      onClick={() => setSelectedBucket(bucket)}
                      type="button"
                    >
                      {bucket}
                      <span>runs</span>
                    </button>
                  ))}
                </fieldset>
              </>
            ) : (
              <div className="locked-prediction">
                <Icon name="lock" size={16} />
                <span>Sign in to make your pick</span>
              </div>
            )}
            {predictionSubmitError && (
              <div className="prediction-error">
                <LoadError
                  message={predictionSubmitError}
                  onRetry={() => void submitPrediction()}
                />
              </div>
            )}
            {!predictionLoading && !predictionLoadError && !myPick && token && (
              <button
                className="primary-button prediction-submit"
                disabled={
                  !selectedBucket || predictionSending || innings?.innings_over
                }
                onClick={() => void submitPrediction()}
                type="button"
              >
                {innings?.innings_over
                  ? "Predictions locked"
                  : predictionSending
                    ? "Saving pick…"
                    : "Lock in my pick"}
              </button>
            )}
            <p className="points-note">
              <span>✦</span> Score up to 10 points with a perfect call.
            </p>
          </section>

          <section
            className="panel leaderboard-panel"
            aria-labelledby="leaderboard-heading"
          >
            <div className="panel-heading compact-heading">
              <div>
                <p className="eyebrow">FRIENDLY RIVALRY</p>
                <h2 id="leaderboard-heading">Leaderboard</h2>
              </div>
              <span className="leaderboard-icon">
                <Icon name="chart" size={18} />
              </span>
            </div>
            {leaderboardError ? (
              <LoadError
                message={leaderboardError}
                onRetry={() => setLeaderboardAttempt((attempt) => attempt + 1)}
              />
            ) : leaderboardLoading && !leaderboard.length ? (
              <Skeleton rows={3} />
            ) : leaderboard.length ? (
              <ol className="leaderboard-list">
                {leaderboard.slice(0, 4).map((entry, index) => (
                  <li
                    key={entry.user_id}
                    className={
                      entry.user_id === user?.id
                        ? "leaderboard-row you"
                        : "leaderboard-row"
                    }
                  >
                    <span className={`rank rank-${index + 1}`}>
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="leader-avatar">
                      {entry.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="leader-name">
                      {entry.name}
                      {entry.user_id === user?.id && <small>YOU</small>}
                    </span>
                    <strong>
                      {entry.points}
                      <span> pts</span>
                    </strong>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="leader-empty">
                <span className="leader-empty-star">✦</span>
                <span>Every great run starts with one pick.</span>
              </div>
            )}
            <div className="leaderboard-footer">
              <span>
                {leaderboard.length} {leaderboard.length === 1 ? "fan" : "fans"}{" "}
                playing
              </span>
              <span>THIS MATCH</span>
            </div>
          </section>

          <section className="ask-panel" aria-labelledby="ask-heading">
            <div className="ask-kicker">
              <Icon name="spark" size={16} /> THE MATCH, EXPLAINED
            </div>
            <h2 id="ask-heading">Curious about something?</h2>
            <p>Ask a question. Get an answer from the match data.</p>
            <form
              onSubmit={(event) => void askMatch(event)}
              className="ask-form"
            >
              <label className="sr-only" htmlFor="ask-question">
                Ask the match a question
              </label>
              <input
                id="ask-question"
                maxLength={1000}
                onChange={(event) => setAskQuestion(event.target.value)}
                placeholder="Who’s scored the most?"
                value={askQuestion}
              />
              {recognitionConstructor && (
                <button
                  aria-label="Ask by voice"
                  aria-pressed={listening}
                  className={`ask-mic-button${listening ? " is-listening" : ""}`}
                  disabled={asking}
                  onClick={() => {
                    if (listening) {
                      recognitionRef.current?.stop();
                      setListening(false);
                      setSpeechStatus("Listening stopped.");
                    } else {
                      startVoiceQuestion();
                    }
                  }}
                  type="button"
                >
                  <Icon name="mic" size={17} />
                </button>
              )}
              {"speechSynthesis" in window &&
                typeof SpeechSynthesisUtterance !== "undefined" && (
                  <button
                    aria-label={
                      speechMuted
                        ? "Enable spoken answers"
                        : "Mute spoken answers"
                    }
                    aria-pressed={!speechMuted}
                    className="ask-speech-toggle"
                    onClick={() => setSpeechMuted((muted) => !muted)}
                    type="button"
                  >
                    <Icon name={speechMuted ? "mute" : "volume"} size={17} />
                  </button>
                )}
              <button
                aria-label="Ask question"
                disabled={!askQuestion.trim() || asking}
                type="submit"
              >
                <Icon name="arrow" size={17} />
              </button>
            </form>
            {speechStatus && (
              <p className="ask-speech-status" aria-live="polite" role="status">
                {speechStatus}
              </p>
            )}
            {asking && (
              <p className="ask-response" role="status">
                Checking the scorecard…
              </p>
            )}
            {answer && (
              <p className="ask-response" role="status">
                {answer}
              </p>
            )}
            {askError && (
              <div className="ask-error" role="alert">
                {askError}
                <button
                  className="ask-retry"
                  onClick={() => void askMatch()}
                  type="button"
                >
                  Try again
                </button>
              </div>
            )}
            {!asking && !answer && !askError && (
              <p className="ask-empty">
                Your answer will appear here after you ask.
              </p>
            )}
            <div className="ask-suggestions">
              <button
                onClick={() => setAskQuestion("Who has the best strike rate?")}
                type="button"
              >
                Best strike rate?
              </button>
              <button
                onClick={() =>
                  setAskQuestion("How many runs in the last over?")
                }
                type="button"
              >
                Last over runs?
              </button>
            </div>
          </section>
        </aside>
      </div>
      <footer className="match-footer">
        <span>Krikbuzz · Made for match day</span>
        <span>Keep it kind. Keep it cricket.</span>
      </footer>
    </div>
  );
}

function ballLabel(ball: Ball) {
  if (ball.wicket_type) return "W";
  if (ball.extra_type?.toLowerCase() === "wide") return "Wd";
  if (ball.extra_type?.toLowerCase().replace("-", "_") === "no_ball")
    return "Nb";
  return String(ball.runs_bat + ball.extra_runs);
}

function ballColor(ball: Ball) {
  if (ball.wicket_type) return "ball-wicket";
  const runs = ball.runs_bat + ball.extra_runs;
  if (runs === 4) return "ball-four";
  if (runs >= 6) return "ball-six";
  if (runs === 0) return "ball-dot";
  return "ball-run";
}

function deliveryDescription(ball: Ball) {
  if (ball.wicket_type)
    return `WICKET — ${ball.wicket_type.replaceAll("_", " ")}`;
  const runs = ball.runs_bat + ball.extra_runs;
  if (ball.extra_type) return `${runs} ${ball.extra_type.replaceAll("_", " ")}`;
  if (runs === 0) return "no run";
  if (runs === 4) return "FOUR! Driven to the boundary";
  if (runs >= 6) return "SIX! That’s gone all the way";
  return `${runs} ${runs === 1 ? "run" : "runs"}`;
}

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function AdminScreen({
  token,
  user,
  onLogin,
}: {
  token: string | null;
  user: User | null;
  onLogin: () => void;
}) {
  const [running, setRunning] = useState<boolean | null>(null);
  const [simulatorMetrics, setSimulatorMetrics] = useState<{
    running: boolean;
    paused: boolean;
    intervalMs: number;
    lastBallAt: number | null;
    leaderInstanceId: string | null;
  } | null>(null);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [speed, setSpeed] = useState(3000);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [failedAction, setFailedAction] = useState<
    "start" | "stop" | "speed" | null
  >(null);
  const [saving, setSaving] = useState(false);
  const speedDraftChanged = useRef(false);
  const authorized = Boolean(token && user?.role === "admin");

  useEffect(() => {
    if (!authorized || !token) return;
    let active = true;
    const refreshMetrics = async () => {
      try {
        const result = await apiRequest<{
          simulator: typeof simulatorMetrics;
        }>("/api/metrics", {}, token);
        if (!active) return;
        if (!result.simulator) {
          setMetricsError("Simulator metrics are unavailable.");
          return;
        }
        setSimulatorMetrics(result.simulator);
        setRunning(result.simulator.running);
        if (!speedDraftChanged.current) {
          setSpeed(result.simulator.intervalMs);
        }
        setMetricsError(null);
      } catch (requestError) {
        if (active) {
          setMetricsError(
            requestError instanceof Error
              ? requestError.message
              : "Simulator metrics are unavailable.",
          );
        }
      }
    };
    void refreshMetrics();
    const interval = window.setInterval(() => void refreshMetrics(), 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [authorized, token]);

  const control = async (action: "start" | "stop" | "speed") => {
    if (!token) return;
    setSaving(true);
    setError(null);
    setConfirmation(null);
    setFailedAction(null);
    try {
      const result = await apiRequest<{
        simulation: { is_running: boolean; interval_ms: number };
      }>(
        "/api/matches/demo/simulate",
        {
          method: "POST",
          body: JSON.stringify(
            action === "speed" ? { action, intervalMs: speed } : { action },
          ),
        },
        token,
      );
      setRunning(result.simulation.is_running);
      setSpeed(result.simulation.interval_ms);
      speedDraftChanged.current = false;
      setConfirmation(
        action === "speed"
          ? `Delivery interval applied: ${(result.simulation.interval_ms / 1000).toFixed(2)} sec.`
          : action === "start"
            ? "The demo simulator is running."
            : "The demo simulator is paused.",
      );
      setFailedAction(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Simulator command failed.",
      );
      setFailedAction(action);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="content-frame admin-page">
      <div className="match-breadcrumb">
        <span className="eyebrow">PITCHSIDE CONTROL ROOM</span>
      </div>
      <section className="admin-heading">
        <span className="admin-symbol">
          <Icon name="settings" size={25} />
        </span>
        <p className="eyebrow">SIMULATOR CONTROLS</p>
        <h1>Run the match.</h1>
        <p>Manage the live demo feed and tune delivery speed for match day.</p>
      </section>
      {!authorized ? (
        <div className="admin-lockout">
          <Icon name="lock" size={22} />
          <h2>Admin access only</h2>
          <p>Sign in with an administrator account to control the simulator.</p>
          <button className="primary-button" onClick={onLogin} type="button">
            Sign in
          </button>
        </div>
      ) : (
        <section
          className="admin-control-card"
          aria-label="Demo simulator controls"
        >
          <div className="admin-card-header">
            <div>
              <span className="match-format">DEMO MATCH</span>
              <h2>Live ball simulator</h2>
            </div>
            <span className={running ? "sim-status sim-running" : "sim-status"}>
              <span className="live-dot" />{" "}
              {running === null
                ? metricsError
                  ? "STATUS UNAVAILABLE"
                  : "LOADING STATUS"
                : running
                  ? "RUNNING"
                  : "PAUSED"}
            </span>
          </div>
          <p>
            Control the real-time ball feed broadcast to match centre viewers.
          </p>
          <dl className="admin-simulator-metrics">
            <div>
              <dt>Current interval</dt>
              <dd>
                {simulatorMetrics
                  ? `${(simulatorMetrics.intervalMs / 1000).toFixed(2)} sec`
                  : "Loading..."}
              </dd>
            </div>
            <div>
              <dt>Leader instance</dt>
              <dd>
                {simulatorMetrics?.leaderInstanceId ?? "No leader reported"}
              </dd>
            </div>
            <div>
              <dt>Last ball</dt>
              <dd>
                {simulatorMetrics?.lastBallAt
                  ? new Date(simulatorMetrics.lastBallAt).toLocaleTimeString()
                  : "No ball recorded"}
              </dd>
            </div>
          </dl>
          {metricsError && (
            <p className="admin-metrics-error" role="status">
              {metricsError} Retrying...
            </p>
          )}
          {error && (
            <div className="form-error" role="alert">
              <span>{error}</span>
              {failedAction && (
                <button
                  className="text-button"
                  onClick={() => void control(failedAction)}
                  type="button"
                >
                  Try again
                </button>
              )}
            </div>
          )}
          {confirmation && (
            <p className="admin-confirmation" role="status">
              {confirmation}
            </p>
          )}
          <div className="simulator-actions">
            <button
              className="primary-button"
              disabled={saving}
              onClick={() => void control("start")}
              type="button"
            >
              Start simulation
            </button>
            <button
              className="secondary-button"
              disabled={saving}
              onClick={() => void control("stop")}
              type="button"
            >
              Pause simulation
            </button>
          </div>
          <div className="speed-control">
            <label className="field-label" htmlFor="sim-speed">
              Delivery interval <span>{(speed / 1000).toFixed(2)} sec</span>
            </label>
            <input
              id="sim-speed"
              max="3000"
              min="250"
              onChange={(event) => {
                speedDraftChanged.current = true;
                setSpeed(Number(event.target.value));
              }}
              step="250"
              type="range"
              value={speed}
            />
            <div className="speed-scale">
              <span>0.25 sec · Fast</span>
              <span>3 sec · Slow</span>
            </div>
            <button
              className="secondary-button"
              disabled={saving}
              onClick={() => void control("speed")}
              type="button"
            >
              Apply delivery speed
            </button>
          </div>
        </section>
      )}
      <div className="admin-note">
        <Icon name="spark" size={16} /> Changes apply to the shared live demo
        match.
      </div>
    </div>
  );
}

export default App;
