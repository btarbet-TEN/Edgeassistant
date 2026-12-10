import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export const ADMIN_COOKIE = "edge_admin";
export const ADMIN_OAUTH_COOKIE = "edge_admin_oauth";
export const SESSION_SECONDS = 12 * 60 * 60;
export const OAUTH_SECONDS = 10 * 60;
export const GOOGLE_CALLBACK_PATH = "/admin/oauth/callback";

interface SignInAttempt {
  state: string;
  verifier: string;
  nonce: string;
  expires: number;
}

function allowedEmails(): string[] {
  return (process.env.ADMIN_GOOGLE_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

export function googleAdminConfig() {
  const clientId = process.env.ADMIN_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.ADMIN_GOOGLE_CLIENT_SECRET?.trim();
  const originValue = process.env.ADMIN_GOOGLE_ORIGIN?.trim() ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
  if (!clientId || !clientSecret || !originValue || !allowedEmails().length) return null;
  try {
    const url = new URL(originValue);
    if (url.origin !== originValue.replace(/\/$/, "")) return null;
    if (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && url.hostname === "localhost" && url.protocol === "http:")) return null;
    return {
      clientId, clientSecret, origin: url.origin,
      redirectUri: new URL(GOOGLE_CALLBACK_PATH, url.origin).href,
      secure: url.protocol === "https:",
    };
  } catch {
    return null;
  }
}

export function adminConfigured(): boolean {
  return Boolean(googleAdminConfig());
}

function equal(a: string, b: string): boolean {
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

function signature(value: string, purpose: string, secret: string) {
  return createHmac("sha256", secret).update(`${purpose}:${value}`).digest("base64url");
}

function seal(purpose: string, payload: object): string {
  const config = googleAdminConfig();
  if (!config) throw new Error("Google sign-in is not configured.");
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${data}.${signature(data, purpose, config.clientSecret)}`;
}

function open(purpose: string, token: string | undefined, now = Date.now()): Record<string, unknown> | null {
  const config = googleAdminConfig();
  if (!token || token.length > 2048 || !config) return null;
  const [data, sig, extra] = token.split(".");
  if (!data || !sig || extra !== undefined || !equal(sig, signature(data, purpose, config.clientSecret))) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    return payload && typeof payload.expires === "number" && payload.expires > now ? payload : null;
  } catch {
    return null;
  }
}

export function startGoogleSignIn(now = Date.now()) {
  const config = googleAdminConfig();
  if (!config) return null;
  const attempt: SignInAttempt = {
    state: randomBytes(32).toString("base64url"),
    verifier: randomBytes(32).toString("base64url"),
    nonce: randomBytes(32).toString("base64url"),
    expires: now + OAUTH_SECONDS * 1000,
  };
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url, cookie: seal("google-oauth", attempt) };
}

export function readGoogleAttempt(token: string | undefined, state: string | null, now = Date.now()) {
  const attempt = open("google-oauth", token, now);
  if (!attempt || !state || typeof attempt.state !== "string" || !equal(attempt.state, state) ||
      typeof attempt.verifier !== "string" || typeof attempt.nonce !== "string") return null;
  return { verifier: attempt.verifier, nonce: attempt.nonce };
}

export async function verifyGoogleSignIn(code: string, attempt: { verifier: string; nonce: string }): Promise<string | null> {
  const config = googleAdminConfig();
  if (!config) return null;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      code_verifier: attempt.verifier,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Google did not accept the sign-in code.");
  const { id_token: idToken } = await response.json();
  if (typeof idToken !== "string") return null;
  const ticket = await new OAuth2Client(config.clientId).verifyIdToken({ idToken, audience: config.clientId });
  const payload = ticket.getPayload();
  return allowedGoogleEmail(payload, attempt.nonce);
}

export function allowedGoogleEmail(payload: { email?: string; email_verified?: boolean; nonce?: string; sub?: string } | undefined, nonce: string) {
  if (!payload?.sub || typeof payload.nonce !== "string" || !equal(payload.nonce, nonce) ||
      payload.email_verified !== true || typeof payload.email !== "string") return null;
  const email = payload.email.toLowerCase();
  return allowedEmails().includes(email) ? email : null;
}

export function createSessionToken(email: string, now = Date.now()): string {
  if (!allowedEmails().includes(email)) throw new Error("The Google account is not approved for admin access.");
  return seal("google-admin-session", { email, expires: now + SESSION_SECONDS * 1000 });
}

export function sessionValid(token: string | undefined, now = Date.now()): boolean {
  const session = open("google-admin-session", token, now);
  return Boolean(session && typeof session.email === "string" && allowedEmails().includes(session.email));
}

export function adminCookieOptions(maxAge: number, sameSite: "lax" | "strict" = "strict") {
  return { path: "/admin", httpOnly: true, sameSite, secure: googleAdminConfig()?.secure ?? true, maxAge };
}

export async function isAdmin(): Promise<boolean> {
  return sessionValid((await cookies()).get(ADMIN_COOKIE)?.value);
}

export async function requireAdmin(): Promise<void> {
  if (!(await isAdmin())) redirect("/admin/login");
}
