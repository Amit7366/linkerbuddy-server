import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { ACCESS, REFRESH, PROXY_SECRET } = vi.hoisted(() => ({
  ACCESS: "a".repeat(40),
  REFRESH: "r".repeat(40),
  PROXY_SECRET: "p".repeat(40),
}));

vi.mock("@/config/env.js", () => ({
  env: {
    JWT_ACCESS_SECRET: ACCESS,
    JWT_REFRESH_SECRET: REFRESH,
    JWT_ACCESS_EXPIRES_IN: "15m",
    JWT_REFRESH_EXPIRES_IN: "2h",
    REFRESH_COOKIE_NAME: "refreshToken",
    AUTH_PROXY_SECRET: PROXY_SECRET,
  },
}));

import {
  ANONYMOUS_MAX,
  AUTH_MAX,
  REFRESH_ANONYMOUS_MAX,
  REFRESH_MAX,
  SIGNED_IN_MAX,
  authRateLimiter,
  globalRateLimiter,
  refreshRateLimiter,
  signedInRateLimiter,
} from "./rateLimiter.js";

const token = (sub: string) => jwt.sign({ sub, email: `${sub}@example.test`, role: "STAFF" }, ACCESS);
const refreshToken = (sub: string) => jwt.sign({ sub, jti: `${sub}-jti` }, REFRESH);

let base = "";
let server: ReturnType<express.Express["listen"]>;
let authBase = "";
let authServer: ReturnType<express.Express["listen"]>;

async function listen(app: express.Express) {
  const srv = app.listen(0);
  await new Promise((resolve) => srv.once("listening", resolve));
  return { srv, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` };
}

beforeAll(async () => {
  // Login on its own app so the shared anonymous bucket from other tests does not interfere.
  const authApp = express();
  authApp.use(express.json());
  authApp.post("/api/v1/auth/login", authRateLimiter, (_req, res) => {
    res.json({ ok: true });
  });
  ({ srv: authServer, url: authBase } = await listen(authApp));

  const app = express();
  app.use(express.json());
  app.use(globalRateLimiter);
  app.use(signedInRateLimiter);
  app.post("/api/v1/auth/refresh", refreshRateLimiter, (_req, res) => {
    res.json({ ok: true });
  });
  app.get("/api/v1/ping", (_req, res) => {
    res.json({ ok: true });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  authServer.close();
});

async function hit(times: number, init: RequestInit = {}, path = "/api/v1/ping", origin = base) {
  const statuses: number[] = [];
  for (let i = 0; i < times; i += 1) {
    const res = await fetch(`${origin}${path}`, init);
    statuses.push(res.status);
  }
  return statuses;
}

const bearer = (sub: string): RequestInit => ({ headers: { Authorization: `Bearer ${token(sub)}` } });
const refreshBody = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const proxied = (ip: string, secret?: string): RequestInit => ({
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Client-IP": ip,
    ...(secret === undefined ? {} : { "X-Proxy-Secret": secret }),
  },
  body: "{}",
});
const login = (times: number, init: RequestInit) => hit(times, init, "/api/v1/auth/login", authBase);

describe("rate limiters", () => {
  it("lets a signed-in user go well past the anonymous limit", async () => {
    const statuses = await hit(ANONYMOUS_MAX + 50, bearer("user-a"));
    expect(statuses.every((status) => status === 200)).toBe(true);
  });

  it("counts signed-in users separately and stops one user at the per-user limit", async () => {
    const statuses = await hit(SIGNED_IN_MAX - (ANONYMOUS_MAX + 50) + 1, bearer("user-a"));
    expect(statuses.at(-1)).toBe(429);
    expect((await hit(1, bearer("user-b")))[0]).toBe(200);
  });

  it("keeps the per-IP limit for anonymous requests and invalid tokens", async () => {
    const anonymous = await hit(ANONYMOUS_MAX, { headers: { Authorization: "Bearer not-a-real-token" } });
    expect(anonymous.every((status) => status === 200)).toBe(true);
    expect((await hit(1))[0]).toBe(429);
    // A signed-in user on the same IP is unaffected.
    expect((await hit(1, bearer("user-c")))[0]).toBe(200);
  });

  it("counts anonymous traffic by X-Client-IP only when the proxy secret matches", async () => {
    // The previous test used up the anonymous bucket for 127.0.0.1.
    const ping = (init: RequestInit) => hit(1, { headers: init.headers });
    expect((await ping(proxied("198.51.100.7", PROXY_SECRET)))[0]).toBe(200);
    expect((await ping(proxied("198.51.100.8", "wrong-secret")))[0]).toBe(429);
    expect((await ping(proxied("198.51.100.9")))[0]).toBe(429);
  });

  it("limits refresh per refresh-token user, not by the shared proxy IP", async () => {
    const one = await hit(REFRESH_MAX + 1, refreshBody({ refreshToken: refreshToken("user-d") }), "/api/v1/auth/refresh");
    expect(one.slice(0, REFRESH_MAX).every((status) => status === 200)).toBe(true);
    expect(one.at(-1)).toBe(429);
    // Another user refreshing through the same proxy IP still works.
    const other = await hit(1, refreshBody({ refreshToken: refreshToken("user-e") }), "/api/v1/auth/refresh");
    expect(other[0]).toBe(200);
  });

  it("caps refresh attempts without a valid token by IP", async () => {
    const statuses = await hit(REFRESH_ANONYMOUS_MAX + 1, refreshBody({ refreshToken: "junk" }), "/api/v1/auth/refresh");
    expect(statuses.at(-1)).toBe(429);
  });

  it("gives each client IP its own login bucket when the proxy secret matches", async () => {
    const first = await login(AUTH_MAX + 1, proxied("203.0.113.1", PROXY_SECRET));
    expect(first.slice(0, AUTH_MAX).every((status) => status === 200)).toBe(true);
    expect(first.at(-1)).toBe(429);
    // Another user behind the same Next.js host still gets in.
    expect((await login(1, proxied("203.0.113.2", PROXY_SECRET)))[0]).toBe(200);
  });

  it("ignores X-Client-IP on login when the secret is wrong or missing", async () => {
    // Rotating the header must not give fresh buckets: all of these count against 127.0.0.1.
    const statuses: number[] = [];
    for (let i = 0; i < AUTH_MAX; i += 1) {
      statuses.push(...(await login(1, proxied(`192.0.2.${i + 1}`, "wrong-secret"))));
    }
    expect(statuses.every((status) => status === 200)).toBe(true);
    expect((await login(1, proxied("192.0.2.50", "wrong-secret")))[0]).toBe(429);
    expect((await login(1, proxied("192.0.2.51")))[0]).toBe(429);
  });

  it("ignores an X-Client-IP value that is not an IP address", async () => {
    // Same 127.0.0.1 bucket as the previous test, which is already full.
    expect((await login(1, proxied("not-an-ip", PROXY_SECRET)))[0]).toBe(429);
  });
});
