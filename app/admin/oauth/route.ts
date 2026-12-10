import { NextResponse } from "next/server";
import { ADMIN_OAUTH_COOKIE, OAUTH_SECONDS, adminCookieOptions, googleAdminConfig, startGoogleSignIn } from "@/lib/admin-auth";
import { checkLoginLimit, visitorKey } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  const config = googleAdminConfig();
  if (!config) return NextResponse.redirect(new URL("/admin/login", origin));
  if (origin !== config.origin) return NextResponse.redirect(new URL("/admin/login", config.origin));
  if (!(await checkLoginLimit(visitorKey(request.headers)))) {
    return NextResponse.redirect(new URL("/admin/login?error=limit", config.origin));
  }
  const attempt = startGoogleSignIn();
  if (!attempt) return NextResponse.redirect(new URL("/admin/login", origin));
  const response = NextResponse.redirect(attempt.url);
  response.cookies.set(ADMIN_OAUTH_COOKIE, attempt.cookie, adminCookieOptions(OAUTH_SECONDS, "lax"));
  return response;
}
