import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_COOKIE, ADMIN_OAUTH_COOKIE, SESSION_SECONDS, adminCookieOptions,
  createSessionToken, googleAdminConfig, readGoogleAttempt, verifyGoogleSignIn,
} from "@/lib/admin-auth";

export async function GET(request: NextRequest) {
  const config = googleAdminConfig();
  const origin = request.nextUrl.origin;
  function finish(path: string, email?: string) {
    const response = NextResponse.redirect(new URL(path, config?.origin ?? origin), 303);
    response.cookies.set(ADMIN_OAUTH_COOKIE, "", adminCookieOptions(0, "lax"));
    if (email) response.cookies.set(ADMIN_COOKIE, createSessionToken(email), adminCookieOptions(SESSION_SECONDS, "lax"));
    return response;
  }

  const query = request.nextUrl.searchParams;
  if (!config || origin !== config.origin || query.has("error")) return finish("/admin/login?error=signin");
  const code = query.get("code");
  const attempt = readGoogleAttempt(request.cookies.get(ADMIN_OAUTH_COOKIE)?.value, query.get("state"));
  if (!code || !attempt) return finish("/admin/login?error=signin");

  try {
    const email = await verifyGoogleSignIn(code, attempt);
    return email ? finish("/admin", email) : finish("/admin/login?error=access");
  } catch {
    return finish("/admin/login?error=signin");
  }
}
