import type { RequestHandler } from "express";

const DEVELOPMENT_ORIGIN = "http://localhost:5173";

export const createOriginAllowlist = (
  corsOrigin = process.env.CORS_ORIGIN,
  nodeEnv = process.env.NODE_ENV,
): ReadonlySet<string> => {
  const origins = (corsOrigin ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (nodeEnv === "development") origins.push(DEVELOPMENT_ORIGIN);

  return new Set(origins);
};

export const isOriginAllowed = (
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean => origin === undefined || allowedOrigins.has(origin);

export const createCorsMiddleware =
  (allowedOrigins: ReadonlySet<string>): RequestHandler =>
  (request, response, next) => {
    const origin = request.get("Origin");
    if (origin && !allowedOrigins.has(origin)) {
      return response.status(403).json({ error: "Origin not allowed" });
    }

    if (origin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.vary("Origin");
    }

    if (request.method === "OPTIONS") {
      response.vary("Access-Control-Request-Method");
      response.vary("Access-Control-Request-Headers");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      response.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type",
      );
      return response.status(204).end();
    }

    return next();
  };
