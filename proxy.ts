import { NextResponse, type NextRequest } from "next/server";
import { publicUrl } from "@/lib/account-config";
import { PATH_HEADER } from "@/lib/return-path";
import { isSameOrigin, needsSameOrigin } from "@/lib/request-origin";

const INVITE_COOKIE = "hsw_invite";

export function proxy(request: NextRequest) {
  // CSRF: a request that could change something with the owner's session cookie must come from
  // the console's own pages. The cookie is SameSite=Lax, which still sends it from a sibling
  // subdomain (same site), and a body-less or text/plain POST needs no preflight. One check here
  // covers every session route (docs/device-api.md, Human API).
  if (
    needsSameOrigin({
      method: request.method,
      pathname: request.nextUrl.pathname,
      cookieNames: request.cookies.getAll().map((cookie) => cookie.name),
    }) &&
    !isSameOrigin({
      secFetchSite: request.headers.get("sec-fetch-site"),
      origin: request.headers.get("origin"),
      forwardedHost: request.headers.get("x-forwarded-host"),
      host: request.headers.get("host"),
      publicUrl: publicUrl(),
    })
  ) {
    return NextResponse.json({ error: "invalid_origin" }, { status: 403 });
  }
  // /login?invite=inv_… keeps the code in a short-lived cookie so the sign-up gate
  // can read it on any sign-in method, including the OAuth return trip.
  const invite = request.nextUrl.searchParams.get("invite");
  if (request.nextUrl.pathname === "/login" && invite?.startsWith("inv_")) {
    const url = request.nextUrl.clone();
    url.searchParams.delete("invite");
    const response = NextResponse.redirect(url);
    response.cookies.set(INVITE_COOKIE, invite, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: 60 * 60,
    });
    return response;
  }
  // The page's own path, so a sign-in redirect can come back to it (lib/return-path.ts).
  // Always overwritten here, so a browser can't supply its own.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
    // Every API path, even one ending in an image extension (a MAC like `aabbccddeeff.png` still
    // parses), so the Origin check above never skips a session route.
    "/api/:path*",
  ],
};
