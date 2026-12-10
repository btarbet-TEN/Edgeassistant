import { NextResponse } from "next/server";
import { ADMIN_COOKIE, ADMIN_OAUTH_COOKIE, adminCookieOptions } from "@/lib/admin-auth";
import { isSameOrigin } from "@/lib/request";

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers)) return new Response("Forbidden", { status: 403 });
  const form = await request.formData().catch(() => null);
  if (form?.get("action") !== "logout") return new Response("Unsupported action", { status: 400 });
  const response = NextResponse.redirect(new URL("/admin/login", request.url), 303);
  response.cookies.set(ADMIN_COOKIE, "", adminCookieOptions(0, "lax"));
  response.cookies.set(ADMIN_OAUTH_COOKIE, "", adminCookieOptions(0, "lax"));
  return response;
}
