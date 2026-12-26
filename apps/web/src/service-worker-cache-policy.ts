export const shouldCachePublicMatchData = (
  request: Request,
  url: URL,
): boolean =>
  request.method === "GET" &&
  !request.headers.has("Authorization") &&
  (url.pathname === "/api/matches" ||
    /^\/api\/matches\/[^/]+\/(?:scorecard|balls)$/.test(url.pathname));

export const isCacheableApiResponse = (
  response: Response | undefined,
): boolean => response?.ok ?? false;
