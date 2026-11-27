import { isIP } from "node:net";
import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { env } from "@/config/env.js";
import { verifyAccessToken, verifyRefreshToken } from "@/lib/jwt.js";
import { safeEqualSecret } from "@/lib/password.js";

/*
 * Limits are in-memory and per process. A second API replica would need a shared store.
 *
 * Signed-in traffic is counted per user, not per IP: one CRM page makes 10+ API calls, and
 * many staff can share an office IP. Anonymous traffic keeps the per-IP limit.
 */

const WINDOW_MS = 15 * 60 * 1000;
export const ANONYMOUS_MAX = 100;
export const SIGNED_IN_MAX = 1000;
export const REFRESH_MAX = 60;
export const REFRESH_ANONYMOUS_MAX = 30;
export const AUTH_MAX = 10;

/**
 * The caller's IP for rate limiting. The Next.js auth proxy calls the API from its own server IP,
 * so it sends the browser's IP in `X-Client-IP` with `X-Proxy-Secret`. The header is trusted only
 * when that secret matches AUTH_PROXY_SECRET and the value is a valid IP. Otherwise `req.ip`.
 */
export function clientIp(req: Request): string {
  const expected = env.AUTH_PROXY_SECRET;
  const provided = req.get("x-proxy-secret");
  const forwarded = req.get("x-client-ip")?.trim();
  if (expected && provided && forwarded && isIP(forwarded) && safeEqualSecret(provided, expected)) {
    return forwarded;
  }
  return req.ip ?? "";
}

/** Rate-limit key for the caller's IP. IPv6 addresses are grouped by subnet. */
export const clientIpKey = (req: Request) => ipKeyGenerator(clientIp(req));

const verified = new WeakMap<Request, string | null>();

/** User id from a valid Bearer access token, or null. Verified once per request. */
export function rateLimitUserId(req: Request): string | null {
  if (verified.has(req)) return verified.get(req) ?? null;
  let userId: string | null = null;
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    try {
      userId = verifyAccessToken(header.slice(7)).sub || null;
    } catch {
      userId = null;
    }
  }
  verified.set(req, userId);
  return userId;
}

/** A well-formed `lb_live_` API key (F-063). Those requests have their own per-key and per-IP limits. */
export function hasApiKeyBearer(req: Request) {
  return /^Bearer lb_live_[A-Za-z0-9_-]{43}$/.test(req.headers.authorization ?? "");
}

function isRefreshRequest(req: Request) {
  return req.method === "POST" && req.originalUrl.split("?")[0] === "/api/v1/auth/refresh";
}

/** Anonymous traffic, per IP. Signed-in requests and refresh have their own limiters. */
export const globalRateLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: ANONYMOUS_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => Boolean(rateLimitUserId(req)) || isRefreshRequest(req) || hasApiKeyBearer(req),
  keyGenerator: clientIpKey,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many requests, please try again later" },
  },
});

/** Requests with a valid access token, per user. */
export const signedInRateLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: SIGNED_IN_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !rateLimitUserId(req),
  keyGenerator: (req) => `user:${rateLimitUserId(req)}`,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many requests, please slow down and try again shortly" },
  },
});

/**
 * Session refresh. Keyed by the refresh token's user, because the Next.js auth proxy calls
 * this route from its own server IP for every user. Missing or invalid tokens fall back to IP.
 */
export const refreshRateLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: (req) => (refreshUserId(req) ? REFRESH_MAX : REFRESH_ANONYMOUS_MAX),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const userId = refreshUserId(req);
    return userId ? `refresh:${userId}` : `refresh-ip:${ipKeyGenerator(req.ip ?? "")}`;
  },
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many session refreshes, please try again later" },
  },
});

function refreshUserId(req: Request): string | null {
  const bodyToken = typeof req.body?.refreshToken === "string" ? req.body.refreshToken : undefined;
  const cookieToken = req.cookies?.[env.REFRESH_COOKIE_NAME] as string | undefined;
  const token = bodyToken || cookieToken;
  if (!token) return null;
  try {
    return verifyRefreshToken(token).sub || null;
  } catch {
    return null;
  }
}

/** Login and register, per caller IP (the real client IP when the auth proxy vouches for it). */
export const authRateLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: AUTH_MAX,
  keyGenerator: clientIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many auth attempts, please try again later" },
  },
});

export const leadsRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many submissions, please try again later" },
  },
});

export const callsReadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many requests, please try again later" },
  },
});

export const marketplaceReadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many requests, please try again later" },
  },
});

export const marketplaceWriteRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many write attempts, please try again later" },
  },
});

export const reviewsReadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many requests, please try again later" },
  },
});

export const ctaRequestsRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many shortlist requests, please try again later" },
  },
});

export const reviewsWriteRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many review submissions, please try again later" },
  },
});

export const publicInvoiceRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: "Too many requests, please try again later" },
  },
});

export const EXPORT_MAX = 10;

/**
 * CSV exports (F-065), per signed-in user. Each file can be a year of rows, so the budget is small.
 * Mounted after authenticate, so the user id is always known.
 */
export const exportRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: EXPORT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `export:${req.user?.sub ?? rateLimitUserId(req) ?? ipKeyGenerator(req.ip ?? "")}`,
  message: {
    success: false,
    error: { code: "RATE_LIMIT", message: `You can download up to ${EXPORT_MAX} exports an hour. Try again later.` },
  },
});
