import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { getCatalog, type Catalog } from "./catalog";
import { generateGemini, isGeminiModel } from "./gemini";
import { getModel, MAX_REPLY_TOKENS, SUPPORT_EMAIL } from "./config";
import type { TokenUsage } from "./pricing";
import { ReplyFilter, type ReplyPart } from "./reply-filter";
import { retrieve } from "./retrieve";
import { supportReply } from "./support";

export type ChatEvent =
  | ReplyPart
  | { type: "error"; text: string }
  // Internal events: used by the test script, never sent to the browser.
  | { type: "usage"; model: string; usage: TokenUsage }
  | { type: "tool"; query: string; ids: string[] }
  | { type: "dropped"; ids: string[] };

export const FRIENDLY_ERROR =
  `Sorry, I'm having trouble right now. Please try again in a moment, or email ${SUPPORT_EMAIL} if it keeps happening.`;

let systemPrompt: string | null = null;

// The system prompt lives in prompts/system-prompt.txt so it can be edited
// without touching code.
export function getSystemPrompt(): string {
  if (systemPrompt === null) {
    systemPrompt = fs.readFileSync(path.join(process.cwd(), "prompts", "system-prompt.txt"), "utf8").trim();
  }
  return systemPrompt;
}

function todayLine(now: Date): string {
  const date = now.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "America/New_York",
  });
  return `Today's date is ${date}.`;
}

export function prepareChat(catalog: Catalog, history: Anthropic.MessageParam[], now = new Date()) {
  const userMessages = history.filter(({ role }) => role === "user").map(({ content }) => String(content));
  const question = userMessages.pop() ?? "";
  const candidates = retrieve(catalog, question, userMessages);
  const system = [
    getSystemPrompt(),
    todayLine(now),
    JSON.stringify({ records: candidates.promptText, excerpts: candidates.excerpts }),
  ];
  return { question, candidates, system };
}

export interface RunChatOptions {
  client?: Anthropic;
  now?: Date;
}

/**
 * Runs one assistant reply for the given conversation (already trimmed and
 * validated, ending with a user message) and yields reply parts as they
 * stream in.
 */
export async function* runChat(
  history: Anthropic.MessageParam[],
  options: RunChatOptions = {},
): AsyncGenerator<ChatEvent> {
  const support = supportReply(String(history.at(-1)?.content ?? ""));
  if (support) {
    yield { type: "text", text: support };
    return;
  }
  let catalog: Catalog;
  try {
    catalog = await getCatalog();
  } catch (err) {
    console.error("Could not load catalog:", err instanceof Error ? err.message : err);
    yield { type: "error", text: FRIENDLY_ERROR };
    return;
  }

  const { question, candidates, system } = prepareChat(catalog, history, options.now);
  if (candidates.unavailableMenu) {
    const month = candidates.unavailableMenu[0].toUpperCase() + candidates.unavailableMenu.slice(1);
    yield { type: "text", text: `The link for the ${month} Lesson Planning Menu is currently unavailable. For help accessing it, email ${SUPPORT_EMAIL}.` };
    return;
  }
  if (!candidates.items.size && /\b(?:exactly|only show|only want|won['’]t work for me|sheet music|notation|nutcracker)\b/i.test(question)) {
    yield { type: "text", text: "I couldn’t find an EDGE resource that matches those requirements." };
    return;
  }
  if (candidates.exactMenu) {
    const { id, kind, title, url } = candidates.exactMenu;
    yield { type: "card", id, kind, title, url };
    yield { type: "desc", text: "This is the menu for the month you requested. Open it to see the activities and their grade guidance." };
    return;
  }

  const model = getModel();
  if (candidates.excerpts.length) {
    yield { type: "tool", query: question, ids: candidates.excerpts.map(({ id }) => id) };
  }

  const dropped: string[] = [];
  const filter = new ReplyFilter(
    (id) => candidates.items.get(id),
    (id) => {
      dropped.push(id);
      console.error(`Dropped unknown record ID from reply: ${JSON.stringify(id)}`);
    },
  );
  try {
    if (isGeminiModel(model)) {
      const reply = await generateGemini(model, history, system);
      yield { type: "usage", model, usage: reply.usage };
      if (!reply.text) throw new Error("Gemini returned an empty reply");
      if (/\{\s*"records"\s*:/i.test(reply.text)) throw new Error("Gemini echoed the internal catalog payload");
      yield* emit(filter.push(reply.text));
    } else {
      const client = options.client ?? new Anthropic({ timeout: 15_000, maxRetries: 0 });
      const stream = client.messages.stream({ model, max_tokens: MAX_REPLY_TOKENS, system: system.map((text) => ({ type: "text", text })), messages: history });
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield* emit(filter.push(event.delta.text));
        }
      }
      const message = await stream.finalMessage();
      yield { type: "usage", model: message.model, usage: message.usage };
    }
  } catch (err) {
    console.error("Model request failed:", model, describeError(err));
    yield* emit(filter.flush());
    if (dropped.length) yield { type: "dropped", ids: dropped };
    yield { type: "error", text: FRIENDLY_ERROR };
    return;
  }

  yield* emit(filter.flush());
  if (dropped.length) yield { type: "dropped", ids: dropped };
}

function* emit(parts: ReplyPart[]): Generator<ChatEvent> {
  for (const part of parts) yield part;
}

function describeError(err: unknown): string {
  if (err instanceof Anthropic.APIError) return `${err.status ?? "?"} ${err.name}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}
