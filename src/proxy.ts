import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/session-cookie";

/**
 * A quick first gate: no session cookie → pages redirect to /login (keeping the page to return
 * to), API calls get 401. It doesn't touch the database; every page and route handler checks the
 * session and the role itself (requireUser / requireApi in src/lib/auth.ts).
 */
export function proxy(request: NextRequest) {
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  // The cron routes, Telegram's webhook and the Mac publisher have no session; they authenticate in
  // the route itself (CRON_SECRET, TELEGRAM_WEBHOOK_SECRET, PUBLISHER_TOKEN).
  if (
    pathname === "/api/research/tick" ||
    pathname === "/api/research/feeds" ||
    pathname === "/api/telegram/webhook" ||
    pathname.startsWith("/api/publisher/")
  )
    return NextResponse.next();
  if (pathname.startsWith("/api/"))
    return Response.json(
      {
        error: {
          code: "unauthorized",
          message: "Your session has ended. Sign in again.",
          retryable: false,
        },
      },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  const login = new URL("/login", request.url);
  if (pathname + search !== "/") login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except exactly /login, Next's assets and static files.
  matcher: [
    "/((?!login(?:/|$)|_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
