import argon2 from "argon2";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";

export type UserRole = "fan" | "admin";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  created_at: Date;
}

export interface StoredUser extends AuthUser {
  password_hash: string;
}

export interface AuthRepository {
  findUserByEmail(email: string): Promise<StoredUser | undefined>;
  createUser(input: {
    email: string;
    password_hash: string;
    name: string;
  }): Promise<StoredUser>;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super("Email already exists");
    this.name = "DuplicateEmailError";
  }
}

declare module "express-serve-static-core" {
  interface Request {
    authUser?: Pick<AuthUser, "id" | "email" | "role">;
  }
}

const signupSchema = z.object({
  email: z
    .string()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
});

const loginSchema = z.object({
  email: z
    .string()
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(128),
});

const publicUser = ({ id, email, name, role }: AuthUser) => ({
  id,
  email,
  name,
  role,
});

const createToken = (user: AuthUser, secret: string) =>
  jwt.sign({ email: user.email, role: user.role }, secret, {
    subject: user.id,
    expiresIn: "1h",
    issuer: "krikbuzz-live",
  });

export const createAuthRouter = (
  repository: AuthRepository,
  jwtSecret: string,
) => {
  const router = Router();

  router.post("/signup", async (request, response, next) => {
    const parsed = signupSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid signup input" });
      return;
    }

    try {
      const password_hash = await argon2.hash(parsed.data.password);
      const user = await repository.createUser({
        email: parsed.data.email,
        password_hash,
        name: parsed.data.name,
      });
      response.status(201).json({
        token: createToken(user, jwtSecret),
        user: publicUser(user),
      });
    } catch (error) {
      if (error instanceof DuplicateEmailError) {
        response.status(409).json({ error: "Email already registered" });
        return;
      }
      next(error);
    }
  });

  router.post("/login", async (request, response, next) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid login input" });
      return;
    }

    try {
      const user = await repository.findUserByEmail(parsed.data.email);
      if (
        !user ||
        !(await argon2.verify(user.password_hash, parsed.data.password))
      ) {
        response.status(401).json({ error: "Invalid email or password" });
        return;
      }
      response.json({
        token: createToken(user, jwtSecret),
        user: publicUser(user),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
};

export const authenticate = (jwtSecret: string): RequestHandler => {
  return (request: Request, response: Response, next: NextFunction) => {
    const authorization = request.get("authorization");
    const match = authorization?.match(/^Bearer\s+([^\s]+)$/i);
    if (!match) {
      response.status(401).json({ error: "Authentication required" });
      return;
    }

    try {
      const payload = jwt.verify(match[1], jwtSecret, {
        issuer: "krikbuzz-live",
      });
      if (
        typeof payload === "string" ||
        !payload.sub ||
        typeof payload.email !== "string" ||
        (payload.role !== "fan" && payload.role !== "admin")
      ) {
        response.status(401).json({ error: "Invalid or expired token" });
        return;
      }

      request.authUser = {
        id: payload.sub,
        email: payload.email,
        role: payload.role,
      };
      next();
    } catch {
      response.status(401).json({ error: "Invalid or expired token" });
    }
  };
};

export const optionalAuthenticate = (jwtSecret: string): RequestHandler => {
  const requireAuthentication = authenticate(jwtSecret);
  return (request, response, next) => {
    if (!request.get("authorization")) {
      next();
      return;
    }
    requireAuthentication(request, response, next);
  };
};

export const requireRole = (role: UserRole): RequestHandler => {
  return (request, response, next) => {
    if (request.authUser?.role !== role) {
      response.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
};
