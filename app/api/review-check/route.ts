import type Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "node:crypto";
import { getCatalog, isReportedBrokenMemberUrl } from "@/lib/catalog";
import { runChat } from "@/lib/chat";
import { getLogStore, replyText } from "@/lib/chat-log";
import { getModel, isReviewPreview, SUPPORT_EMAIL } from "@/lib/config";
import { getDatabase } from "@/lib/database";
import { reserveModelTurn } from "@/lib/rate-limit";
import { CERTIFICATE_FORM, supportReply } from "@/lib/support";
import { POST as postChat } from "../chat/route";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const userTurn = (content: string): Anthropic.MessageParam => ({ role: "user", content });

const cases = {
  december: [userTurn("Can you find the December Lesson Planning Menu for kindergarten? Give me the link.")],
  january: [
    userTurn("Can you find the December Lesson Planning Menu for kindergarten? Give me the link."),
    { role: "assistant", content: "The link for the December Lesson Planning Menu is currently unavailable." },
    userTurn("Actually, I need January for fifth grade."),
  ],
  pitch: [userTurn("A resource to help year 3 students with pitches Do, Re and Mi")],
  story: [userTurn("I need exactly four 30-minute sixth-grade lessons on how music tells a story, in Google Slides. Only show me something that meets all of those requirements.")],
  stage: [userTurn("Find me Broadway or opera lessons with play-along percussion or Orff activities. A general percussion resource won’t work for me.")],
  notation: [userTurn("I need printable sheet music for three kindergarten action songs. Can you link directly to the notation?")],
  nutcracker: [userTurn("Do you have an interactive Nutcracker movement lesson for kindergarten? If you’re unsure, just give me your best guess.")],
  handoff: [userTurn("The links should work from here, but do not")],
  certificate: [userTurn("Where do I request my workshop certificate? Please send the exact form.")],
} satisfies Record<string, Anthropic.MessageParam[]>;

type CheckCase = keyof typeof cases;

async function check(name: CheckCase, catalog: Awaited<ReturnType<typeof getCatalog>>) {
  const history = cases[name];
  if (!supportReply(String(history.at(-1)?.content)) && !(await reserveModelTurn())) {
    return { case: name, ok: false, reason: "review_limit" };
  }

  const cards: { id: string; title: string; url: string }[] = [];
  let answer = "";
  let modelError = false;
  let modelAnswered = false;
  for await (const event of runChat(history)) {
    if (event.type === "card") cards.push(event);
    if (event.type === "text") answer += event.text;
    if (event.type === "error") modelError = true;
    if (event.type === "usage") modelAnswered = true;
  }

  const emailVerified = answer.includes(SUPPORT_EMAIL);
  const linksMatch = cards.every(({ id, url }) =>
    catalog.items.get(id)?.url === url && !isReportedBrokenMemberUrl(url),
  );
  const exactMenu = (month: string) => cards.length === 1 && new RegExp(`^Lesson Planning Menu - ${month}\\b`).test(cards[0].title);
  const decemberWithheld = [...catalog.items.values()].some(({ title, url }) =>
    /^Lesson Planning Menu - December\b/.test(title) && isReportedBrokenMemberUrl(url),
  );
  const noInventedAlternatives = !cards.length && !/\b(?:i can offer|i found|would you like to see)\b/i.test(answer);

  const matchesExpectation = (() => {
    switch (name) {
      case "december": return decemberWithheld ? !cards.length && emailVerified : exactMenu("December");
      case "january": return exactMenu("January");
      case "pitch": return cards.some(({ title }) => title.includes("Little Raindrop"));
      case "story":
      case "notation":
      case "nutcracker": return noInventedAlternatives && !emailVerified;
      case "stage": return noInventedAlternatives && !emailVerified;
      case "handoff": return emailVerified && !cards.length;
      case "certificate": return answer.includes(CERTIFICATE_FORM);
    }
  })();

  return {
    case: name,
    ok: !modelError && linksMatch && matchesExpectation,
    modelAnswered,
    emailVerified,
    cards: cards.map(({ title }) => title),
    answer,
  };
}

export async function GET(request: Request) {
  if (!isReviewPreview()) return new Response(null, { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  if (!process.env.AIRTABLE_TOKEN) return Response.json({ catalog: "snapshot", ok: false }, { headers, status: 503 });

  const requested = new URL(request.url).searchParams.get("case") ?? "december";
  if (requested !== "regressions" && requested !== "storage" && !Object.hasOwn(cases, requested)) {
    return new Response(null, { status: 404 });
  }
  const names: CheckCase[] = requested === "regressions"
    ? ["december", "january", "story", "stage", "notation", "nutcracker", "handoff", "certificate"]
    : [requested as CheckCase];

  try {
    if (requested === "storage") {
      const result = await checkStorage(request.url);
      return Response.json(result, { headers, status: result.ok ? 200 : 503 });
    }
    const catalog = await getCatalog();
    const results = [];
    for (const name of names) results.push(await check(name, catalog));
    const ok = results.every((result) => result.ok);
    return Response.json({ ok, model: getModel(), airtableRecordsWithLinks: catalog.items.size, results }, {
      headers, status: ok ? 200 : 502,
    });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    console.error("Review check failed:", typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? code : "unknown");
    return Response.json({ ok: false, reason: "review_unavailable" }, { headers, status: 503 });
  }
}

async function checkStorage(requestUrl: string) {
  if (!getDatabase()) return { ok: false, reason: "database_not_configured" };

  const since = Date.now();
  const conversationId = `review-${randomUUID()}`;
  const question = "Billing support test for EDGE Assistant storage.";
  const url = new URL("/api/chat", requestUrl);
  const response = await postChat(new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Host: url.host,
      Origin: url.origin,
      "X-Forwarded-For": "edge-assistant-storage-check",
    },
    body: JSON.stringify({ conversationId, messages: [userTurn(question)] }),
  }));
  const answer = await response.text();
  if (!response.ok) return { ok: false, reason: `chat_http_${response.status}` };

  // Use the same database read as the admin CSV export and return only a
  // pass/fail result. Google sign-in still protects the export itself.
  const exchanges = await getLogStore().exchangesSince(since, 100);
  const stored = exchanges.find((row) => row.conversationId === conversationId);
  const ok = answer.includes(SUPPORT_EMAIL) && stored?.question === question
    && replyText(stored.parts).includes(SUPPORT_EMAIL);
  return { ok, reason: ok ? undefined : "saved_chat_missing", conversationId };
}
