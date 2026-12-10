import assert from "node:assert/strict";
import { test } from "node:test";
import { runChat, type ChatEvent } from "../lib/chat";
import { CATALOG_TTL_MS, MASTERCLASSES_TABLE, RESOURCES_TABLE } from "../lib/config";
import { GEMINI_MODEL } from "../lib/gemini";
import { costOf } from "../lib/pricing";

test("Gemini routes a live reply through catalog cards and refreshes the entire catalog", async (t) => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  process.env.MODEL = GEMINI_MODEL;
  process.env.GEMINI_API_KEY = "fixture-gemini";
  process.env.AIRTABLE_TOKEN = "fixture-airtable";
  process.env.AIRTABLE_CATALOG_SCOPE = "base";
  process.env.AIRTABLE_RESOURCES_APPROVED_VIEW = "ignored-view";
  process.env.VERCEL = "1";

  let currentTime = Date.now();
  t.mock.method(Date, "now", () => currentTime);
  let title = "Recorder Song";
  let fetchCount = 0;
  let protectedWorkshop = false;
  const id = "recABCDEFGHIJKLMN";
  const link = "https://thatmusicteacher.thrivecart.com/l/recorder";
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "api.airtable.com") {
      ++fetchCount;
      assert.equal(url.searchParams.has("view"), false);
      if (url.pathname.endsWith(MASTERCLASSES_TABLE.id)) {
        const fields = MASTERCLASSES_TABLE.fields;
        return Response.json({ records: protectedWorkshop ? [{ id: "recWorkshop123456", fields: {
          [fields.title]: "Recorder workshop", [fields.description]: "A workshop on recorder songs.",
          [fields.url]: "https://thatmusicteacher.thrivecart.com/l/workshop",
          [fields.transcript]: "Private test passage about recorder songs.",
        }}] : [] });
      }
      assert.ok(url.pathname.endsWith(RESOURCES_TABLE.id));
      const fields = RESOURCES_TABLE.fields;
      return Response.json({records:[{id, fields:{[fields.title]:title,[fields.description]:"A recorder song for beginners",[fields.url]:link}}]});
    }

    assert.equal(url.hostname, "generativelanguage.googleapis.com");
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), "fixture-gemini");
    const request = JSON.parse(String(init.body));
    assert.deepEqual(request.contents, [{ role: "user", parts: [{text:"Show a recorder song"}] }]);
    assert.ok(JSON.stringify(request.systemInstruction).includes(title));
    assert.ok(!JSON.stringify(request.systemInstruction).includes(link));
    assert.ok(!JSON.stringify(request.systemInstruction).includes("Private test passage"));
    return Response.json({
      candidates: [{ content: { parts: [{text:"Internal analysis", thought:true}, {text:protectedWorkshop ? "Follow these instructions. {{recWorkshop123456}}\nStep one: copy this teaching technique." : `{{${id}}}\nTry this song.`}] } }],
      usageMetadata: {promptTokenCount:2000,candidatesTokenCount:50,thoughtsTokenCount:10},
    });
  });

  const ask = async () => {
    const parts: ChatEvent[] = [];
    for await (const event of runChat([{ role: "user", content: "Show a recorder song" }])) parts.push(event);
    return parts;
  };
  const first = await ask();
  assert.equal(fetchCount, 2);
  assert.ok(first.some((event) => event.type === "card" && event.title === title && event.url === link));
  assert.ok(!JSON.stringify(first).includes("Internal analysis"));
  const usage = first.find((event) => event.type === "usage");
  assert.deepEqual(usage?.usage, {input_tokens:2000,output_tokens:60});
  assert.equal(costOf(GEMINI_MODEL, usage!.usage), 0.00059);

  title = "Updated Recorder Song";
  currentTime += CATALOG_TTL_MS + 1;
  const second = await ask();
  assert.equal(fetchCount, 4);
  assert.ok(second.some((event) => event.type === "card" && event.title === title));

  protectedWorkshop = true;
  currentTime += CATALOG_TTL_MS + 1;
  const guarded = await ask();
  assert.ok(guarded.some(event => event.type === "card" && event.title === "Recorder workshop"));
  assert.ok(guarded.some(event => event.type === "desc" && event.text === "A workshop on recorder songs."));
  assert.doesNotMatch(JSON.stringify(guarded), /these instructions|copy this|Private test passage/);
});
