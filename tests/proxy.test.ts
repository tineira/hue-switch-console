import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "@/proxy";
import { isSameOrigin, needsSameOrigin } from "@/lib/request-origin";

// TIN-1547 item 5 / NEW-3, TIN-1532 item 5: the Origin check in proxy.ts for every session
// request that could change something. TIN-1351 item 1: /api/health passes the proxy untouched.

const COOKIE = "__Secure-hsw.session_token=abc";
const HTTP_COOKIE = "hsw.session_token=abc";

function call(
  url: string,
  init: { method?: string; headers?: Record<string, string> } = {},
): Response {
  return proxy(new NextRequest(url, { method: init.method ?? "POST", headers: init.headers ?? {} }));
}

/** NextResponse.next(): the request goes on to its route. */
function passed(res: Response): boolean {
  return res.status === 200 && res.headers.get("x-middleware-next") === "1";
}

async function refused(res: Response): Promise<boolean> {
  return res.status === 403 && ((await res.json()) as { error?: string }).error === "invalid_origin";
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the Origin check in proxy.ts", () => {
  const url = "https://hue.example.org/api/switches/aabbccddeeff/block";

  it("a same-origin fetch (Sec-Fetch-Site: same-origin) passes", () => {
    expect(passed(call(url, { headers: { cookie: COOKIE, "sec-fetch-site": "same-origin", origin: "https://hue.example.org" } }))).toBe(true);
  });

  it("a sibling subdomain (same-site) and another site are refused with 403 invalid_origin", async () => {
    expect(await refused(call(url, { headers: { cookie: COOKIE, "sec-fetch-site": "same-site", origin: "https://blog.example.org" } }))).toBe(true);
    expect(await refused(call(url, { headers: { cookie: COOKIE, "sec-fetch-site": "cross-site", origin: "https://evil.test" } }))).toBe(true);
    // A navigation the user started (an address typed, a bookmark) is not the console's page either.
    expect(await refused(call(url, { headers: { cookie: COOKIE, "sec-fetch-site": "none" } }))).toBe(true);
  });

  it("a same-origin Sec-Fetch-Site wins over a missing Origin; another value loses even with a matching Origin", async () => {
    expect(passed(call(url, { headers: { cookie: COOKIE, "sec-fetch-site": "same-origin", host: "hue.example.org" } }))).toBe(true);
    expect(await refused(call(url, { headers: { cookie: COOKIE, "sec-fetch-site": "same-site", origin: "https://hue.example.org", host: "hue.example.org" } }))).toBe(true);
  });

  it("without Sec-Fetch-Site: Origin `null` and a missing Origin are refused (fail closed)", async () => {
    expect(await refused(call(url, { headers: { cookie: COOKIE, origin: "null", host: "hue.example.org" } }))).toBe(true);
    expect(await refused(call(url, { headers: { cookie: COOKIE, host: "hue.example.org" } }))).toBe(true);
    expect(await refused(call(url, { headers: { cookie: COOKIE, origin: "https://evil.test", host: "hue.example.org" } }))).toBe(true);
  });

  it("without Sec-Fetch-Site: an Origin naming the request's host passes (self-hosted, no BETTER_AUTH_URL)", () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    expect(passed(call("http://10.0.0.5:3000/api/keys", { headers: { cookie: HTTP_COOKIE, origin: "http://hue.lan:3000", host: "hue.lan:3000" } }))).toBe(true);
  });

  it("x-forwarded-host wins over host, and only its first value counts", async () => {
    const headers = { cookie: COOKIE, origin: "https://hue.example.org", host: "internal:3000" };
    expect(passed(call(url, { headers: { ...headers, "x-forwarded-host": "hue.example.org, proxy.internal" } }))).toBe(true);
    expect(await refused(call(url, { headers: { ...headers, "x-forwarded-host": "proxy.internal, hue.example.org" } }))).toBe(true);
  });

  it("an Origin equal to BETTER_AUTH_URL passes whatever the host header says", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://hue.example.org/");
    expect(passed(call(url, { headers: { cookie: COOKIE, origin: "https://hue.example.org", host: "127.0.0.1:3000" } }))).toBe(true);
  });

  it("never applies to a request without the session cookie (devices, CI, cron, webhooks)", () => {
    expect(passed(call("https://hue.example.org/api/device/register", { headers: { authorization: "Bearer x", "sec-fetch-site": "cross-site" } }))).toBe(true);
    expect(passed(call("https://hue.example.org/api/firmware/simple", { headers: { cookie: "other=1" } }))).toBe(true);
  });

  it("never applies to Better Auth's own routes, to reads, or outside /api", () => {
    expect(passed(call("https://hue.example.org/api/auth/callback/github", { headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } }))).toBe(true);
    expect(passed(call(url, { method: "GET", headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } }))).toBe(true);
    expect(passed(call(url, { method: "HEAD", headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } }))).toBe(true);
    expect(passed(call(url, { method: "OPTIONS", headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } }))).toBe(true);
    // Server actions post to pages; Next checks their Origin itself.
    expect(passed(call("https://hue.example.org/login", { headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } }))).toBe(true);
  });

  it("applies to PUT, PATCH and DELETE as well as POST", async () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      expect(await refused(call(url, { method, headers: { cookie: COOKIE, "sec-fetch-site": "cross-site" } })), method).toBe(true);
    }
  });

  it("the pure rules: the http cookie name counts, an unreadable Origin fails", () => {
    expect(needsSameOrigin({ method: "post", pathname: "/api/keys", cookieNames: ["hsw.session_token"] })).toBe(true);
    expect(needsSameOrigin({ method: "POST", pathname: "/api/auth", cookieNames: ["hsw.session_token"] })).toBe(false);
    expect(needsSameOrigin({ method: "POST", pathname: "/api/keys", cookieNames: ["hsw.session_data"] })).toBe(false);
    expect(isSameOrigin({ secFetchSite: null, origin: "not a url", forwardedHost: null, host: "x", publicUrl: null })).toBe(false);
    expect(isSameOrigin({ secFetchSite: null, origin: "file://x", forwardedHost: null, host: "x", publicUrl: null })).toBe(false);
  });
});

describe("inventory: every route that can change something is behind the check or is a bearer route", () => {
  const root = path.resolve(__dirname, "..");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = path.join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : name === "route.ts" ? [p] : [];
    });
  const routes = walk(path.join(root, "app/api")).map((file) => {
    const text = readFileSync(file, "utf8");
    const methods = [...text.matchAll(/export (?:async function|const) (POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
    // app/api/switches/[mac]/route.ts → /api/switches/x
    const rel = path.relative(path.join(root, "app"), path.dirname(file)).split(path.sep);
    const urlPath = "/" + rel.map((part) => (part.startsWith("[") ? "x" : part)).join("/");
    return { file: path.relative(root, file), text, methods, urlPath };
  });

  it("finds the routes", () => {
    expect(routes.filter((r) => r.methods.length > 0).length).toBeGreaterThan(20);
  });

  it("each non-GET export: the proxy runs on its path, and the check applies to a cookie request", () => {
    for (const route of routes) {
      for (const method of route.methods) {
        expect(unstable_doesMiddlewareMatch({ config, url: route.urlPath }), route.file).toBe(true);
        const inScope = needsSameOrigin({ method, pathname: route.urlPath, cookieNames: ["__Secure-hsw.session_token"] });
        if (inScope) continue;
        // Outside the check: only Better Auth's handler, which checks origins itself and reads no
        // console session of ours.
        expect(route.file, `${method} ${route.urlPath}`).toBe(path.join("app", "api", "auth", "[...all]", "route.ts"));
        expect(route.text).toMatch(/toNextJsHandler/);
        expect(route.text).not.toMatch(/getSessionUser|withMac|withBridge/);
      }
    }
  });
});

describe("GET /api/health passes the proxy (TIN-1351)", () => {
  it("the matcher runs the proxy on it, and the proxy lets it through: no redirect, no session", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/health" })).toBe(true);
    const res = call("https://hue.example.org/api/health", { method: "GET" });
    expect(passed(res)).toBe(true);
    expect(res.headers.get("location")).toBeNull();
  });
});
