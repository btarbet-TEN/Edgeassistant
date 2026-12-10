import { readFile } from "node:fs/promises";
import type Anthropic from "@anthropic-ai/sdk";
import { prepareChat, runChat } from "../lib/chat";
import { memberUrl, type Catalog, type CatalogItem } from "../lib/catalog";
import { getModel } from "../lib/config";
import { isGeminiModel } from "../lib/gemini";
import { ReplyFilter } from "../lib/reply-filter";
import { supportReply } from "../lib/support";
import { loadEnvFile } from "./env";

loadEnvFile();

type Turn = { role: "user" | "assistant"; content: string };

function userSessions(data: unknown): string[][] {
  const sessions = (data as { data?: unknown })?.data;
  if (!Array.isArray(sessions)) throw new Error("Expected a Zapier session export with a data array.");
  return sessions.map((session, index) => {
    if (!Array.isArray(session?.messages)) throw new Error(`Session ${index + 1} has no messages array.`);
    return session.messages.flatMap((message: Partial<Turn>) =>
      message?.role === "user" && typeof message.content === "string" && message.content.trim()
        ? [message.content.trim().slice(0, 1000)]
        : [],
    );
  });
}

async function main() {
  const [exportFile, option, ...args] = process.argv.slice(2);
  if (!exportFile) throw new Error("Usage: npx tsx scripts/replay-export.ts EXPORT [--live | --prepare CATALOG | --score CATALOG REPLIES]");
  const sessions = userSessions(JSON.parse(await readFile(exportFile, "utf8")));
  if (option === "--prepare" || option === "--score") {
    const catalogFile = args[0];
    if (!catalogFile) throw new Error("A local catalog JSON file is required.");
    const records: CatalogItem[] = JSON.parse(await readFile(catalogFile, "utf8"));
    const items = new Map(records.filter((record) => memberUrl(record.url)).map((record) => [record.id, record]));
    const catalog: Catalog = { items, transcripts: new Map(), promptText: "", loadedAt: Date.now() };
    if (option === "--score") {
      if (!args[1]) throw new Error("A local candidate replies JSON file is required.");
      const replies: { session: number; turn: number; text: string; eligible: string[] }[] = JSON.parse(await readFile(args[1], "utf8"));
      for (const reply of replies) {
        const eligible = new Set(reply.eligible);
        const dropped: string[] = [];
        const parser = new ReplyFilter((id) => eligible.has(id) ? items.get(id) : undefined, (id) => dropped.push(id));
        const parts = [...parser.push(reply.text), ...parser.flush()];
        console.log(JSON.stringify({ session: reply.session, turn: reply.turn, dropped, parts }));
      }
      return;
    }
    const plan = sessions.map((questions) => questions.map((question, i) => {
      const support = supportReply(question);
      if (support) return { question, support };
      const history: Anthropic.MessageParam[] = questions.slice(0, i + 1).map((content) => ({ role: "user", content }));
      const { candidates, system } = prepareChat(catalog, history);
      return { question, system: system.join("\n\n"), eligible: [...candidates.items.keys()] };
    }));
    process.stdout.write(JSON.stringify(plan));
    return;
  }

  const modelKey = isGeminiModel(getModel()) ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY";
  if (option === "--live" && !process.env[modelKey]) throw new Error(`Configure ${modelKey} for live replay.`);
  for (const [s, questions] of sessions.entries()) {
    const history: Anthropic.MessageParam[] = [];
    for (const [i, question] of questions.entries()) {
      history.push({ role: "user", content: question });
      const support = supportReply(question);
      if (option !== "--live") {
        console.log(JSON.stringify({ session: s + 1, turn: i + 1, route: support ? "support" : "search" }));
        continue;
      }
      const start = performance.now();
      let errors = 0;
      let answer = "";
      const cards: string[] = [];
      for await (const event of runChat(history.slice(-9))) {
        if (event.type === "text" || event.type === "desc") answer += event.text;
        if (event.type === "card") {
          answer += `\n{{${event.id}}}\n`;
          cards.push(event.id);
        }
        if (event.type === "error") errors++;
      }
      history.push({ role: "assistant", content: answer.trim() || "The assistant could not complete the search." });
      console.log(JSON.stringify({ session: s + 1, turn: i + 1, durationMs: Math.round(performance.now() - start), errors, answer, cards }));
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
