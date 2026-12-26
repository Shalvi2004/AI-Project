import { useCallback, useEffect, useRef, useState } from "react";
import { matchSocketUrl, type MatchEvent } from "./api.js";

export type ConnectionStatus = "live" | "reconnecting" | "offline";
const socketConnectivityEvent = "krikbuzz:websocket-connectivity";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

const parseEvent = (value: unknown): MatchEvent | undefined => {
  if (!isRecord(value) || typeof value.type !== "string") return undefined;
  if (
    value.type === "ball" &&
    typeof value.seq === "number" &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    typeof value.innings === "number" &&
    Number.isSafeInteger(value.innings) &&
    typeof value.over === "number" &&
    Number.isSafeInteger(value.over) &&
    typeof value.ball_in_over === "number" &&
    Number.isSafeInteger(value.ball_in_over) &&
    typeof value.batter === "string" &&
    typeof value.bowler === "string" &&
    typeof value.runs_bat === "number" &&
    typeof value.extra_runs === "number" &&
    typeof value.is_legal === "boolean" &&
    isNullableString(value.extra_type) &&
    isNullableString(value.wicket_type) &&
    isNullableString(value.player_out)
  ) {
    return {
      type: "ball",
      seq: value.seq,
      innings: value.innings,
      over: value.over,
      ball_in_over: value.ball_in_over,
      batter: value.batter,
      bowler: value.bowler,
      runs_bat: value.runs_bat,
      extra_type: value.extra_type,
      extra_runs: value.extra_runs,
      is_legal: value.is_legal,
      wicket_type: value.wicket_type,
      player_out: value.player_out,
      ...(typeof value.commentary === "string"
        ? { commentary: value.commentary }
        : {}),
    };
  }
  if (
    value.type === "commentary" &&
    typeof value.seq === "number" &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    typeof value.text === "string"
  ) {
    return { type: "commentary", seq: value.seq, text: value.text };
  }
  if (
    value.type === "chat" &&
    typeof value.id === "string" &&
    typeof value.match_id === "string" &&
    typeof value.user_id === "string" &&
    typeof value.name === "string" &&
    typeof value.text === "string" &&
    typeof value.created_at === "string"
  ) {
    return {
      type: "chat",
      id: value.id,
      match_id: value.match_id,
      user_id: value.user_id,
      name: value.name,
      text: value.text,
      created_at: value.created_at,
    };
  }
  if (value.type === "leaderboard") return { type: "leaderboard" };
  if (
    value.type === "innings_summary" &&
    typeof value.innings === "number" &&
    Number.isSafeInteger(value.innings) &&
    value.innings > 0 &&
    Array.isArray(value.highlights) &&
    value.highlights.every((item) => typeof item === "string")
  ) {
    return {
      type: "innings_summary",
      innings: value.innings,
      highlights: value.highlights,
    };
  }
  return undefined;
};

export const useMatchSocket = (matchId: string | null) => {
  const [events, setEvents] = useState<MatchEvent[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>("offline");
  const [lastSeq, setLastSeq] = useState(0);
  const lastSeqRef = useRef(0);
  const retryRef = useRef<() => void>(() => {});
  const retry = useCallback(() => retryRef.current(), []);

  useEffect(() => {
    const notifySocketConnectivity = (connected: boolean) => {
      window.dispatchEvent(
        new CustomEvent(socketConnectivityEvent, { detail: connected }),
      );
    };
    setEvents([]);
    setLastSeq(0);
    lastSeqRef.current = 0;
    if (!matchId) {
      setStatus("offline");
      notifySocketConnectivity(false);
      return;
    }

    let socket: WebSocket | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let stopped = false;
    const seenChatIds = new Set<string>();
    const pendingCommentary = new Map<number, string>();

    const connect = () => {
      if (stopped) return;
      if (!navigator.onLine) {
        setStatus("offline");
        notifySocketConnectivity(false);
        scheduleReconnect();
        return;
      }

      setStatus("reconnecting");
      const connection = new WebSocket(
        matchSocketUrl(matchId, lastSeqRef.current),
      );
      socket = connection;

      connection.onopen = () => {
        if (stopped) return;
        setStatus("live");
        notifySocketConnectivity(true);
        stableTimer = setTimeout(() => {
          attempts = 0;
          stableTimer = undefined;
        }, 10000);
      };
      connection.onmessage = (message) => {
        if (stopped) return;
        notifySocketConnectivity(true);
        let raw: unknown;
        try {
          raw = JSON.parse(String(message.data));
        } catch (error) {
          console.warn("Ignoring invalid match event", error);
          return;
        }
        const event = parseEvent(raw);
        if (!event) return;

        if (event.type === "ball") {
          if (event.seq <= lastSeqRef.current) return;
          lastSeqRef.current = event.seq;
          setLastSeq(event.seq);
          const commentary = pendingCommentary.get(event.seq);
          if (commentary !== undefined) pendingCommentary.delete(event.seq);
          setEvents((current) =>
            [
              {
                ...event,
                ...(commentary !== undefined ? { commentary } : {}),
              },
              ...current.filter(
                (item) => item.type !== "ball" || item.seq !== event.seq,
              ),
            ].slice(0, 80),
          );
          return;
        }

        if (event.type === "commentary") {
          if (event.seq > lastSeqRef.current) {
            pendingCommentary.set(event.seq, event.text);
          }
          setEvents((current) =>
            current.map((item) =>
              item.type === "ball" && item.seq === event.seq
                ? { ...item, commentary: event.text }
                : item,
            ),
          );
          return;
        }

        if (event.type === "chat") {
          if (seenChatIds.has(event.id)) return;
          seenChatIds.add(event.id);
        }
        setEvents((current) => [event, ...current].slice(0, 80));
      };
      connection.onclose = (event) => {
        if (socket !== connection) return;
        notifySocketConnectivity(false);
        if (stableTimer) clearTimeout(stableTimer);
        stableTimer = undefined;
        if (!stopped) {
          console.warn("Match WebSocket closed", {
            url: connection.url,
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
          });
          setStatus(navigator.onLine ? "reconnecting" : "offline");
          scheduleReconnect();
        }
      };
      connection.onerror = () => {
        console.error("Match WebSocket connection error", {
          url: connection.url,
        });
        notifySocketConnectivity(false);
        connection.close();
      };
    };

    const scheduleReconnect = () => {
      if (stopped || retryTimer) return;
      const baseDelay = Math.min(1000 * 2 ** attempts, 30000);
      const jitter = 0.75 + Math.random() * 0.5;
      attempts += 1;
      retryTimer = setTimeout(
        () => {
          retryTimer = undefined;
          connect();
        },
        Math.round(baseDelay * jitter),
      );
    };

    const handleOffline = () => {
      if (socket?.readyState === WebSocket.OPEN) {
        setStatus("live");
        notifySocketConnectivity(true);
        return;
      }
      setStatus("offline");
      notifySocketConnectivity(false);
      if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    };
    const handleOnline = () => {
      retryNow();
    };
    const retryNow = () => {
      if (stopped) return;
      if (socket?.readyState === WebSocket.OPEN) {
        setStatus("live");
        notifySocketConnectivity(true);
        return;
      }
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = undefined;
      if (socket && socket.readyState !== WebSocket.CLOSED) {
        socket.onclose = null;
        notifySocketConnectivity(false);
        socket.close();
      }
      socket = undefined;
      attempts = 0;
      connect();
    };

    retryRef.current = retryNow;
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    connect();
    return () => {
      stopped = true;
      retryRef.current = () => {};
      notifySocketConnectivity(false);
      if (retryTimer) clearTimeout(retryTimer);
      if (stableTimer) clearTimeout(stableTimer);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      socket?.close();
    };
  }, [matchId]);

  return { events, status, lastSeq, retry };
};
