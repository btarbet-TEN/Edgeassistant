import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { POST } from "../app/api/chat/route";
import { getCatalog } from "../lib/catalog";
import { getLogStore } from "../lib/chat-log";
import { FRIENDLY_ERROR, runChat, type ChatEvent } from "../lib/chat";
import { CATALOG_TTL_MS } from "../lib/config";

test("catalog outage, provider timeout, and a failed transcript write", async (t) => {
  const oldToken = process.env.AIRTABLE_TOKEN;
  process.env.AIRTABLE_TOKEN = "fixture";
  t.after(() => {
    if (oldToken === undefined) delete process.env.AIRTABLE_TOKEN;
    else process.env.AIRTABLE_TOKEN = oldToken;
  });
  let airtableUp = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /^https:\/\/api\.airtable\.com\//);
    if (!airtableUp) return new Response(null, { status: 503 });
    return Response.json({ records: [] });
  });
  const question: Anthropic.MessageParam[] = [{ role: "user", content: "Show me a recorder song" }];
  const client = new Anthropic({ apiKey: "fixture" });
  const providerCall = t.mock.method(client.messages, "stream", () => { throw new Anthropic.APIConnectionTimeoutError(); });
  t.mock.method(console, "error", () => {});

  const reply = async () => {
    const events: ChatEvent[] = [];
    for await (const event of runChat(question, { client })) events.push(event);
    return events;
  };
  assert.deepEqual(await reply(), [{ type: "error", text: FRIENDLY_ERROR }]);
  assert.equal(providerCall.mock.callCount(), 0);

  airtableUp = true;
  const lastSuccessful = await getCatalog();
  airtableUp = false;
  t.mock.method(Date, "now", () => lastSuccessful.loadedAt + CATALOG_TTL_MS + 1);
  assert.equal(await getCatalog(), lastSuccessful);
  assert.deepEqual(await reply(), [{ type: "error", text: FRIENDLY_ERROR }]);

  const save = t.mock.method(getLogStore(), "save", async () => { throw new Error("fixture write failure"); });
  const response = await POST(new Request("https://local.test/api/chat", {
    method: "POST",
    headers: { Host: "local.test", Origin: "https://local.test", "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "This link is broken." }] }),
  }));
  assert.equal(response.status, 200);
  assert.match(await response.text(), /hello@tarbeteducationnetwork\.com/);
  assert.equal(save.mock.callCount(), 1);
});
