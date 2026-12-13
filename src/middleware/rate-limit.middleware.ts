import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { env } from "../config/env.js";

/**
 * Counts attempts per IP and email. When the API sits behind another proxy (e.g. the frontend on Vercel
 * proxying /api to the API, also on Vercel), every request can arrive from the same proxy IP. Adding the
 * email keeps one person's failed logins from locking out the whole team.
 */
function attemptKey(req: Request): string {
  const ip = ipKeyGenerator(req.ip ?? "unknown");
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  return email ? `${ip}:${email}` : ip;
}

const options = {
  windowMs: 15 * 60 * 1000,
  message: { error: "Too many attempts, please try again later" },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: attemptKey,
  skip: () => env.nodeEnv === "test",
} as const;

export const loginLimiter = rateLimit({ ...options, limit: 10 });

export const forgotPasswordLimiter = rateLimit({ ...options, limit: 5 });
