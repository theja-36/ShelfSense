import { NextResponse, type NextRequest } from "next/server";
import { supabaseConfigured } from "@/lib/supabase/env";
import { updateSession } from "@/lib/supabase/proxy";

// Runs before every matched request. Keeps the session fresh and gates /app.
// With no Supabase env the app stays an open local demo (Phase 1 behaviour).
export async function proxy(request: NextRequest) {
  if (!supabaseConfigured()) return NextResponse.next();

  const { response, user } = await updateSession(request);
  const { pathname } = request.nextUrl;
  const demo = request.cookies.get("arcatic-demo")?.value === "1";

  const needsAuth = pathname.startsWith("/app") || pathname === "/onboarding";
  if (needsAuth && !user && !(demo && pathname.startsWith("/app"))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  }
  if (pathname === "/login" && user) {
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/app/:path*", "/onboarding", "/login", "/invite/:path*", "/auth/:path*"],
};
