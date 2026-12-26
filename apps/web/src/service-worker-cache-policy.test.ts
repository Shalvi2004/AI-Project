import { describe, expect, it } from "vitest";
import {
  isCacheableApiResponse,
  shouldCachePublicMatchData,
} from "./service-worker-cache-policy.js";

const request = (path: string, options?: RequestInit) =>
  new Request(`https://krikbuzz.example${path}`, options);

describe("service worker match-data cache policy", () => {
  it("allows only public GET match lists, scorecards, and ball history", () => {
    for (const path of [
      "/api/matches",
      "/api/matches/demo/scorecard",
      "/api/matches/demo/balls?since=10",
    ]) {
      const url = new URL(path, "https://krikbuzz.example");
      expect(shouldCachePublicMatchData(request(path), url)).toBe(true);
    }

    const postRequest = request("/api/matches", { method: "POST" });
    expect(
      shouldCachePublicMatchData(postRequest, new URL(postRequest.url)),
    ).toBe(false);
  });

  it("excludes authorization-bearing and private API requests", () => {
    const paths = [
      "/api/auth/login",
      "/api/matches/demo/predictions",
      "/api/matches/demo/chat",
      "/api/matches/demo/ask",
      "/api/push/public-key",
    ];
    for (const path of paths) {
      const url = new URL(path, "https://krikbuzz.example");
      expect(shouldCachePublicMatchData(request(path), url)).toBe(false);
    }

    const authorized = request("/api/matches/demo/scorecard", {
      headers: { Authorization: "Bearer private-token" },
    });
    expect(
      shouldCachePublicMatchData(authorized, new URL(authorized.url)),
    ).toBe(false);
  });

  it("accepts only successful 2xx responses for caching", () => {
    expect(isCacheableApiResponse(new Response("ok", { status: 200 }))).toBe(
      true,
    );
    expect(isCacheableApiResponse(new Response(null, { status: 204 }))).toBe(
      true,
    );
    expect(
      isCacheableApiResponse(new Response("unauthorized", { status: 401 })),
    ).toBe(false);
    expect(
      isCacheableApiResponse(new Response("server error", { status: 500 })),
    ).toBe(false);
    expect(isCacheableApiResponse(undefined)).toBe(false);
  });
});
