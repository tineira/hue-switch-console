// Same-origin proof for the session API (CSRF). Used by proxy.ts for every request that could
// change something with the owner's session cookie. Pure: headers and env in, a verdict out.

import { normalizeOrigin } from "@/lib/console-url";

/** Better Auth's session cookie: `hsw.session_token`, `__Secure-hsw.session_token` over https. */
const SESSION_COOKIE_SUFFIX = "hsw.session_token";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether the check applies: a method that can change something, a path under `/api/` that is not
 * Better Auth's own (`/api/auth/*` runs its own origin check), and a session cookie. Device, CI,
 * cron and webhook callers send no session cookie, so they are never refused here; a session
 * route without the cookie answers 401 on its own.
 */
export function needsSameOrigin(input: { method: string; pathname: string; cookieNames: string[] }): boolean {
  if (SAFE_METHODS.has(input.method.toUpperCase())) return false;
  const path = input.pathname;
  if (!path.startsWith("/api/")) return false;
  if (path === "/api/auth" || path.startsWith("/api/auth/")) return false;
  return input.cookieNames.some((name) => name.endsWith(SESSION_COOKIE_SUFFIX));
}

/** The first value of a header that may carry a comma-separated chain (`x-forwarded-host`). */
function firstValue(raw: string | null): string | null {
  const value = raw?.split(",")[0]?.trim().toLowerCase();
  return value ? value : null;
}

/**
 * Whether the request shows it comes from the console's own pages. `Sec-Fetch-Site: same-origin`
 * passes; any other `Sec-Fetch-Site` value fails. Without that header (an older browser), the
 * `Origin` header must be present, not `null`, and either name the host the request was sent to
 * (`x-forwarded-host`, else `host`; as lib/origin.ts) or equal the console's public URL
 * (BETTER_AUTH_URL). Anything else fails: a cookie request with no proof of its origin does
 * nothing. `req.url` is never used (it carries the server's bind address, not the public host).
 */
export function isSameOrigin(input: {
  secFetchSite: string | null;
  origin: string | null;
  forwardedHost: string | null;
  host: string | null;
  publicUrl: string | null;
}): boolean {
  const site = input.secFetchSite?.trim().toLowerCase();
  if (site) return site === "same-origin";
  const raw = input.origin?.trim();
  if (!raw || raw === "null") return false;
  const origin = normalizeOrigin(raw);
  if (!origin) return false;
  const target = firstValue(input.forwardedHost) ?? firstValue(input.host);
  if (target && new URL(origin).host.toLowerCase() === target) return true;
  const configured = normalizeOrigin(input.publicUrl);
  return configured !== null && configured === origin;
}
