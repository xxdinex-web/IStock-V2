import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken, encode } from "next-auth/jwt";
import { ACCESS_TOKEN_TTL_MS, REFRESH_TOKEN_TTL_MS } from "@/lib/auth-constants";

// Everything else needs a login. API routes check for themselves (and answer 401 instead of
// redirecting); /ui-test only exists when the server was started with UI_TEST=1.
const PUBLIC_PATHS = /^\/(login\/?$|api\/|_next\/|ui-test(\/|$)|(icon|next|vercel)\.svg$)/;

/**
 * What a signed-out visitor gets: the login page. Server action calls are let through because
 * each action refuses by itself (src/lib/session.ts) with a message the open form can show;
 * redirecting them here would lose what the user typed.
 */
function signedOut(req: NextRequest) {
  const isActionCall = req.method === "POST" && req.headers.has("next-action");
  if (isActionCall || PUBLIC_PATHS.test(req.nextUrl.pathname)) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", req.url), 303);
}

// Server Components can't write cookies in the App Router, so getServerSession()
// alone can never persist a refreshed token back to the browser. This runs before
// every request and is the one place that can both read and rewrite the session
// cookie — it silently renews the access token while the user is still within the
// refresh window, and lets the cookie's own maxAge lapse (forcing re-login) once
// there's been no activity for REFRESH_TOKEN_TTL_MS.
export async function middleware(req: NextRequest) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return NextResponse.next();

  // NextAuth names the cookie after NEXTAUTH_URL, which behind a proxy can differ from the
  // protocol seen here, so look for both names before deciding that nobody is logged in.
  let secureCookie = req.nextUrl.protocol === "https:";
  let token = await getToken({ req, secret, secureCookie });
  if (!token) {
    token = await getToken({ req, secret, secureCookie: !secureCookie });
    if (token) secureCookie = !secureCookie;
  }
  if (!token) return signedOut(req);

  const now = Date.now();
  const accessTokenExpires = typeof token.accessTokenExpires === "number" ? token.accessTokenExpires : 0;
  if (now < accessTokenExpires) {
    return NextResponse.next();
  }

  const refreshTokenExpires = typeof token.refreshTokenExpires === "number" ? token.refreshTokenExpires : 0;
  let res: NextResponse;

  if (now < refreshTokenExpires) {
    // Inside the refresh window — silently reissue both.
    res = NextResponse.next();
    token.accessTokenExpires = now + ACCESS_TOKEN_TTL_MS;
    token.refreshTokenExpires = now + REFRESH_TOKEN_TTL_MS;
    delete token.error;
  } else {
    // Refresh window has also lapsed — flag it so getServerSession()'s session()
    // callback returns no user and callers force a real re-login.
    res = signedOut(req);
    token.error = "RefreshTokenExpired";
  }

  const encoded = await encode({ token, secret, maxAge: REFRESH_TOKEN_TTL_MS / 1000 });
  const cookieName = secureCookie ? "__Secure-next-auth.session-token" : "next-auth.session-token";
  res.cookies.set(cookieName, encoded, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    path: "/",
    maxAge: REFRESH_TOKEN_TTL_MS / 1000,
  });
  return res;
}

export const config = {
  matcher: ["/((?!api/auth|_next/static|_next/image|favicon.ico).*)"],
};
