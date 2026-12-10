import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { LoginTicket, OAuth2Client } from "google-auth-library";
import { NextRequest } from "next/server";
import { GET as googleCallback } from "../app/admin/oauth/callback/route";
import { allowedGoogleEmail, createSessionToken, readGoogleAttempt, sessionValid, startGoogleSignIn } from "../lib/admin-auth";
import { hashVisitor, MemoryLogStore, replyText, type ExchangeLog } from "../lib/chat-log";
import { csvCell } from "../lib/csv";

const origin = "https://edge.example.com";
const reviewer = "first@example.com";
process.env.ADMIN_GOOGLE_CLIENT_ID = "fixture.apps.googleusercontent.com";
process.env.ADMIN_GOOGLE_CLIENT_SECRET = "fixture-google-client-secret";
process.env.ADMIN_GOOGLE_ORIGIN = origin;
process.env.ADMIN_GOOGLE_EMAILS = reviewer + ",second@example.com";

test("Google sign-in uses an exact callback, state, nonce, and PKCE", () => {
  const now = Date.now();
  const signIn = startGoogleSignIn(now)!;
  const query = signIn.url.searchParams;
  assert.equal(signIn.url.origin, "https://accounts.google.com");
  assert.equal(query.get("redirect_uri"), origin + "/admin/oauth/callback");
  assert.equal(query.get("scope"), "openid email");
  assert.equal(query.get("code_challenge_method"), "S256");
  const attempt = readGoogleAttempt(signIn.cookie, query.get("state"), now);
  assert.ok(attempt);
  assert.equal(query.get("code_challenge"), createHash("sha256").update(attempt.verifier).digest("base64url"));
  assert.equal(query.get("nonce"), attempt.nonce);
  assert.equal(readGoogleAttempt(signIn.cookie, "wrong-state", now), null);
  assert.equal(readGoogleAttempt(signIn.cookie + "x", query.get("state"), now), null);
  assert.equal(readGoogleAttempt(signIn.cookie, query.get("state"), now + 600_000), null);
});

test("Google sessions require a verified approved account and respect allowlist removal", () => {
  const payload = { sub: "google-subject", email: reviewer, email_verified: true, nonce: "fixture-nonce" };
  assert.equal(allowedGoogleEmail(payload, "fixture-nonce"), reviewer);
  assert.equal(allowedGoogleEmail(payload, "wrong-nonce"), null);
  assert.equal(allowedGoogleEmail({ ...payload, email_verified: false }, "fixture-nonce"), null);
  assert.equal(allowedGoogleEmail({ ...payload, email: "other@example.com" }, "fixture-nonce"), null);
  const token = createSessionToken(reviewer);
  assert.equal(sessionValid(token), true);
  assert.equal(sessionValid(token + "x"), false);
  assert.equal(sessionValid(createSessionToken(reviewer, Date.now() - 13 * 60 * 60 * 1000)), false);
  assert.equal(sessionValid(undefined), false);
  const original = process.env.ADMIN_GOOGLE_EMAILS;
  try {
    process.env.ADMIN_GOOGLE_EMAILS = "second@example.com";
    assert.equal(sessionValid(token), false);
  } finally {
    process.env.ADMIN_GOOGLE_EMAILS = original;
  }
});

test("callback creates an admin cookie only after a valid Google response", async (t) => {
  const attempt = startGoogleSignIn()!;
  const state = attempt.url.searchParams.get("state")!;
  const nonce = attempt.url.searchParams.get("nonce")!;
  const callback = (value: string) => new NextRequest(origin + "/admin/oauth/callback?code=test&state=" + value, {
    headers: { cookie: "edge_admin_oauth=" + attempt.cookie },
  });
  const mockedFetch = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://oauth2.googleapis.com/token");
    assert.equal((options.body as URLSearchParams).get("code_verifier"), readGoogleAttempt(attempt.cookie, state)?.verifier);
    return Response.json({ id_token: "fixture-token" });
  });
  let email = reviewer;
  t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => new LoginTicket("fixture", {
    sub: "google-subject", iss: "https://accounts.google.com", aud: process.env.ADMIN_GOOGLE_CLIENT_ID!,
    iat: 1, exp: 99, email, email_verified: true, nonce,
  }));
  assert.equal((await googleCallback(callback("wrong"))).cookies.get("edge_admin"), undefined);
  assert.equal(mockedFetch.mock.callCount(), 0);
  const response = await googleCallback(callback(state));
  assert.equal(response.headers.get("location"), origin + "/admin");
  const session = response.cookies.get("edge_admin");
  assert.equal(session?.httpOnly, true);
  assert.equal(session?.secure, true);
  assert.equal(sessionValid(session?.value), true);
  assert.equal(response.cookies.get("edge_admin_oauth")?.maxAge, 0);
  email = "outsider@example.com";
  assert.equal((await googleCallback(callback(state))).cookies.get("edge_admin"), undefined);
});

test("visitor hash hides the IP and is stable", () => {
  const h = hashVisitor("203.0.113.9");
  assert.match(h, /^[0-9a-f]{12}$/);
  assert.equal(h, hashVisitor("203.0.113.9"));
  assert.notEqual(h, hashVisitor("203.0.113.10"));
  assert.ok(!h.includes("203"));
});

test("CSV cells are quoted and formula-safe", () => {
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("=HYPERLINK(1)"), `"'=HYPERLINK(1)"`);
  assert.equal(csvCell("-5"), `"'-5"`);
  assert.equal(csvCell(12), '"12"');
});

function exchange(over: Partial<ExchangeLog>): ExchangeLog {
  return {
    id: crypto.randomUUID(),
    conversationId: "conv-aaaaaaaa",
    at: Date.now(),
    visitor: "abc123def456",
    status: "ok",
    question: "Do you have anything on transitions?",
    parts: [],
    searches: [],
    droppedIds: [],
    costUsd: 0.002,
    ...over,
  };
}

test("memory log store groups conversations and counts flags", async () => {
  const store = new MemoryLogStore();
  const now = Date.now();
  await store.save(
    exchange({
      at: now - 2000,
      parts: [
        { type: "text", text: "Here you go:\n" },
        { type: "card", id: "recUlYxE0T6iHsjJh", kind: "Resource", title: "Transitions Pack", url: "https://x.test/a", desc: "Songs." },
      ],
    }),
  );
  await store.save(exchange({ at: now - 1000, question: "That link is wrong.", parts: [{ type: "text", text: "Please email us." }] }));
  await store.save(exchange({ conversationId: "conv-bbbbbbbb", at: now, status: "rate_limited", costUsd: undefined }));

  const list = await store.listConversations(0, 10);
  assert.equal(list.total, 2);
  assert.equal(list.items[0].id, "conv-bbbbbbbb");
  const a = list.items[1];
  assert.equal(a.messages, 2);
  assert.equal(a.noRecs, 1);
  assert.equal(a.firstQuestion, "Do you have anything on transitions?");
  assert.ok(Math.abs(a.costUsd - 0.004) < 1e-9);

  const convo = await store.getConversation("conv-aaaaaaaa");
  assert.equal(convo.length, 2);
  assert.match(replyText(convo[0].parts), /\[Resource: Transitions Pack\] Songs\./);

  const [today] = await store.dailyStats(1);
  assert.equal(today.messages, 2);
  assert.equal(today.rateLimited, 1);
  assert.equal(today.conversations, 2);

  const top = await store.topItems(new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }).slice(0, 7));
  assert.deepEqual(top, [{ id: "recUlYxE0T6iHsjJh", title: "Transitions Pack", count: 1 }]);
});

test("deleting a conversation clears flags and blocks a late exchange", async () => {
  const store = new MemoryLogStore();
  const first = exchange({ at: Date.UTC(2023, 0, 1) });
  await store.save(first);
  await store.save(exchange({ conversationId: "conv-unrelated" }));
  await store.setReviewFlags(first.conversationId, ["repeated", "unresolved"]);
  assert.equal((await store.getConversation(first.conversationId)).length, 1);
  assert.deepEqual(await store.getReviewFlags(first.conversationId), ["repeated", "unresolved"]);
  await store.deleteConversation(first.conversationId);
  await store.save(exchange({ conversationId: first.conversationId }));
  assert.deepEqual(await store.getConversation(first.conversationId), []);
  assert.deepEqual(await store.getReviewFlags(first.conversationId), []);
  assert.equal((await store.listConversations(0, 10)).total, 1);
});
