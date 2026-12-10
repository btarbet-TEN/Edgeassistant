import { createHmac, randomUUID } from "node:crypto";
import { databaseScope, getDatabase, type DatabaseJson } from "./database";

/**
 * Admin chat log. Every member message is saved as one "exchange": the
 * question, the reply exactly as the member saw it (text and cards), any
 * transcript searches, dropped record IDs, token usage and cost. Exchanges
 * are grouped by an anonymous per-conversation ID, and visitors are a
 * one-way hash of the IP address; raw IPs are never stored.
 */

const TIME_ZONE = "America/New_York";

export type LoggedPart =
  | { type: "text"; text: string }
  | { type: "card"; id: string; kind: "Resource" | "Workshop"; title: string; url: string; desc: string };

export interface ExchangeLog {
  id: string;
  conversationId: string;
  at: number;
  visitor: string;
  status: "ok" | "error" | "rate_limited";
  question: string;
  support?: boolean;
  parts: LoggedPart[];
  searches: { query: string; ids: string[] }[];
  droppedIds: string[];
  model?: string;
  tokens?: { input: number; cacheWrite: number; cacheRead: number; output: number };
  costUsd?: number;
  durationMs?: number;
}

export interface ConversationSummary {
  id: string;
  firstAt: number;
  lastAt: number;
  visitor: string;
  firstQuestion: string;
  messages: number;
  costUsd: number;
  noRecs: number;
  errors: number;
  dropped: number;
  rateLimited: number;
}

export interface DayStats {
  day: string;
  messages: number;
  conversations: number;
  costUsd: number;
  noRecs: number;
  errors: number;
  rateLimited: number;
  clicks: number;
}

export const REVIEW_FLAGS = {
  frustration: "Frustration",
  repeated: "Repeated follow-ups",
  unresolved: "Unresolved",
} as const;
export type ReviewFlag = keyof typeof REVIEW_FLAGS;

export interface LogStore {
  recentSaveFailures(): Promise<{ count: number; last: Date | null }>;
  countBlockedRequest(): Promise<void>;
  exportBatches(since: number): AsyncGenerator<ExchangeLog[]>;
  recordResourceClick(): Promise<void>;
  deleteConversation(id: string): Promise<void>;
  getReviewFlags(id: string): Promise<ReviewFlag[]>;
  setReviewFlags(id: string, flags: ReviewFlag[]): Promise<void>;
  save(x: ExchangeLog): Promise<void>;
  listConversations(offset: number, limit: number): Promise<{ total: number; items: ConversationSummary[] }>;
  getConversation(id: string): Promise<ExchangeLog[]>;
  recentExchanges(limit: number): Promise<ExchangeLog[]>;
  exchangesSince(since: number, max: number): Promise<ExchangeLog[]>;
  dailyStats(days: number, now?: Date): Promise<DayStats[]>;
  topItems(month: string): Promise<{ id: string; title: string; count: number }[]>;
}

export const CONVERSATION_ID = /^[A-Za-z0-9-]{8,64}$/;

export function newExchangeId(): string {
  return randomUUID();
}

export function hashVisitor(ip: string): string {
  const salt = process.env.LOG_SALT || process.env.ADMIN_GOOGLE_CLIENT_SECRET || "edge-assistant";
  return createHmac("sha256", salt).update(ip).digest("hex").slice(0, 12);
}

export function dayKey(date: Date): string {
  // en-CA formats as YYYY-MM-DD.
  return date.toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
}

export function monthKey(date: Date): string {
  return dayKey(date).slice(0, 7);
}

export function replyText(parts: LoggedPart[]): string {
  return parts
    .map((p) => (p.type === "text" ? p.text : `\n[${p.kind}: ${p.title}] ${p.desc.trim()}\n`))
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cardsOf(x: ExchangeLog) {
  return x.parts.filter((p): p is Extract<LoggedPart, { type: "card" }> => p.type === "card");
}

export function isNoRec(x: ExchangeLog): boolean {
  return x.status === "ok" && !x.support && cardsOf(x).length === 0;
}

// Kept on globalThis because Next.js bundles each route separately; the
// in-memory fallback must be shared by the chat API and the admin pages.
const shared = globalThis as typeof globalThis & { __edgeLogStore?: LogStore };

export function getLogStore(): LogStore {
  if (!shared.__edgeLogStore) {
    const sql = getDatabase();
    shared.__edgeLogStore = sql ? new PostgresLogStore(sql) : new MemoryLogStore();
  }
  return shared.__edgeLogStore;
}

// Logging must never break a member's chat.
export async function recordExchange(x: ExchangeLog): Promise<void> {
  try {
    await getLogStore().save(x);
  } catch {
    console.error("EDGE_CHAT_SAVE_FAILED");
  }
}

class PostgresLogStore implements LogStore {
  constructor(private readonly sql: NonNullable<ReturnType<typeof getDatabase>>) {}

  async save(x: ExchangeLog) {
    const scope = databaseScope();
    const occurredAt = new Date(x.at);
    const day = dayKey(occurredAt);
    const cost = Number.isFinite(x.costUsd) ? x.costUsd ?? 0 : 0;
    await this.sql.begin(async (sql) => {
      await sql`
        insert into edge_assistant.conversations (scope, id)
        values (${scope}, ${x.conversationId}) on conflict do nothing
      `;
      const [conversation] = await sql<{ deleted: boolean; first_at: Date | null }[]>`
        select deleted, first_at from edge_assistant.conversations
        where scope = ${scope} and id = ${x.conversationId} for update
      `;
      if (conversation.deleted) return;
      const inserted = await sql`
        insert into edge_assistant.exchanges (scope, id, conversation_id, occurred_at, body, no_recommendation)
        values (${scope}, ${x.id}, ${x.conversationId}, ${occurredAt}, ${sql.json(x as unknown as DatabaseJson)}, ${isNoRec(x)})
        on conflict do nothing returning id
      `;
      if (!inserted.length) return;

      await sql`
        update edge_assistant.conversations
        set first_at = least(first_at, ${occurredAt}), last_at = greatest(last_at, ${occurredAt})
        where scope = ${scope} and id = ${x.conversationId}
      `;
      const previousDay = conversation.first_at ? dayKey(new Date(conversation.first_at)) : null;
      const earlierDay = previousDay !== null && day < previousDay;
      if (earlierDay) {
        await sql`
          update edge_assistant.daily_stats set conversations = conversations - 1
          where scope = ${scope} and day = ${previousDay}
        `;
      }
      await sql`
        insert into edge_assistant.daily_stats (scope, day, messages, conversations, cost_usd, no_recs, errors, rate_limited)
        values (${scope}, ${day}, ${Number(x.status !== "rate_limited")}, ${Number(!previousDay || earlierDay)},
          ${cost}, ${Number(isNoRec(x))}, ${Number(x.status === "error")}, ${Number(x.status === "rate_limited")})
        on conflict (scope, day) do update set
          messages = daily_stats.messages + excluded.messages,
          conversations = daily_stats.conversations + excluded.conversations,
          cost_usd = daily_stats.cost_usd + excluded.cost_usd,
          no_recs = daily_stats.no_recs + excluded.no_recs,
          errors = daily_stats.errors + excluded.errors,
          rate_limited = daily_stats.rate_limited + excluded.rate_limited
      `;
      for (const card of cardsOf(x).sort((a, b) => a.id.localeCompare(b.id))) {
        await sql`
          insert into edge_assistant.resource_stats (scope, month, id, title, count)
          values (${scope}, ${day.slice(0, 7)}, ${card.id}, ${card.title}, 1)
          on conflict (scope, month, id) do update set count = resource_stats.count + 1, title = excluded.title
        `;
      }
    });
  }

  async recentSaveFailures() {
    const [summary] = await this.sql<{ count: number; last: Date | null }[]>`
      select coalesce(sum(failures), 0)::int as count, max(last_failure) as last
      from edge_assistant.save_failure_reports
      where scope = ${databaseScope()} and last_failure >= now() - interval '24 hours'
    `;
    return summary;
  }

  async *exportBatches(since: number) {
    const query = this.sql<{ body: ExchangeLog }[]>`
      select body from edge_assistant.exchanges where scope = ${databaseScope()} and occurred_at >= ${new Date(since)}
      order by occurred_at, id
    `;
    for await (const rows of query.cursor(250)) yield rows.map(({ body }) => body);
  }

  async countBlockedRequest() {
    await this.sql`
      insert into edge_assistant.blocked_hours (scope, hour, hits)
      values (${databaseScope()}, date_trunc('hour', now() at time zone 'UTC') at time zone 'UTC', 1)
      on conflict (scope, hour) do update set hits = blocked_hours.hits + 1
    `;
  }

  async recordResourceClick() {
    await this.sql`
      insert into edge_assistant.daily_stats (scope, day, clicks)
      values (${databaseScope()}, ${dayKey(new Date())}, 1)
      on conflict (scope, day) do update set clicks = daily_stats.clicks + 1
    `;
  }

  async deleteConversation(id: string) {
    const scope = databaseScope();
    await this.sql.begin(async (sql) => {
      // A tombstone also prevents a model reply that finishes late from restoring a deleted conversation.
      await sql`
        insert into edge_assistant.conversations (scope, id, deleted) values (${scope}, ${id}, true)
        on conflict (scope, id) do update set deleted = true, flags = '{}', first_at = null, last_at = null
      `;
      await sql`delete from edge_assistant.exchanges where scope = ${scope} and conversation_id = ${id}`;
    });
  }

  async getReviewFlags(id: string) {
    const [row] = await this.sql<{ flags: ReviewFlag[] }[]>`
      select flags from edge_assistant.conversations where scope = ${databaseScope()} and id = ${id} and not deleted
    `;
    return row?.flags ?? [];
  }

  async setReviewFlags(id: string, flags: ReviewFlag[]) {
    await this.sql`
      update edge_assistant.conversations set flags = ${flags}
      where scope = ${databaseScope()} and id = ${id} and not deleted
    `;
  }

  async listConversations(offset: number, limit: number) {
    const scope = databaseScope();
    const [counts, items] = await Promise.all([
      this.sql<{ total: number }[]>`select count(*)::int as total from edge_assistant.conversations where scope = ${scope} and not deleted`,
      this.sql<ConversationSummary[]>`
        select c.id, (extract(epoch from c.first_at) * 1000)::float8 as "firstAt",
          (extract(epoch from c.last_at) * 1000)::float8 as "lastAt",
          first_turn.body->>'visitor' as visitor, left(first_turn.body->>'question', 300) as "firstQuestion",
          totals.*
        from (
          select * from edge_assistant.conversations where scope = ${scope} and not deleted
          order by last_at desc, id limit ${limit} offset ${offset}
        ) c
        cross join lateral (
          select body from edge_assistant.exchanges where scope = c.scope and conversation_id = c.id
          order by occurred_at, id limit 1
        ) first_turn
        cross join lateral (
          select count(*)::int as messages,
            coalesce(sum((body->>'costUsd')::float8), 0) as "costUsd",
            count(*) filter (where no_recommendation)::int as "noRecs",
            count(*) filter (where body->>'status' = 'error')::int as errors,
            count(*) filter (where body->>'status' = 'rate_limited')::int as "rateLimited",
            coalesce(sum(jsonb_array_length(body->'droppedIds')), 0)::int as dropped
          from edge_assistant.exchanges where scope = c.scope and conversation_id = c.id
        ) totals
        order by c.last_at desc, c.id
      `,
    ]);
    return { total: counts[0]?.total ?? 0, items };
  }

  async getConversation(id: string) {
    const rows = await this.sql<{ body: ExchangeLog }[]>`
      select body from edge_assistant.exchanges where scope = ${databaseScope()} and conversation_id = ${id}
      order by occurred_at, id
    `;
    return rows.map(({ body }) => body);
  }

  async recentExchanges(limit: number) {
    const rows = await this.sql<{ body: ExchangeLog }[]>`
      select body from edge_assistant.exchanges where scope = ${databaseScope()}
      order by occurred_at desc, id limit ${limit}
    `;
    return rows.map(({ body }) => body);
  }

  async exchangesSince(since: number, max: number) {
    const rows = await this.sql<{ body: ExchangeLog }[]>`
      select body from edge_assistant.exchanges
      where scope = ${databaseScope()} and occurred_at >= ${new Date(since)}
      order by occurred_at, id limit ${max}
    `;
    return rows.map(({ body }) => body);
  }

  async dailyStats(days: number, now = new Date()) {
    const keys = lastDays(days, now);
    if (!keys.length) return [];
    const rows = await this.sql<DayStats[]>`
      select day::text as day, messages, conversations, cost_usd as "costUsd", no_recs as "noRecs",
        errors, rate_limited as "rateLimited", clicks
      from edge_assistant.daily_stats where scope = ${databaseScope()} and day = any(${keys}::date[])
    `;
    const blocks = await this.sql<{ day: string; count: number }[]>`
      select (hour at time zone ${TIME_ZONE})::date::text as day, sum(hits)::int as count
      from edge_assistant.blocked_hours where scope = ${databaseScope()}
      and hour >= (${keys[keys.length - 1]}::date::timestamp at time zone ${TIME_ZONE})
      group by 1
    `;
    const blocked = new Map(blocks.map((row) => [row.day, row.count]));
    const byDay = new Map(rows.map((row) => [row.day, row]));
    return keys.map((day) => {
      const stats = byDay.get(day) ?? {
        day, messages: 0, conversations: 0, costUsd: 0, noRecs: 0, errors: 0, rateLimited: 0, clicks: 0,
      };
      return { ...stats, rateLimited: stats.rateLimited + (blocked.get(day) ?? 0) };
    });
  }

  async topItems(month: string) {
    return this.sql<{ id: string; title: string; count: number }[]>`
      select id, title, count from edge_assistant.resource_stats
      where scope = ${databaseScope()} and month = ${month} order by count desc, title
    `;
  }
}

/** In-memory store for environments without a configured database. */
export class MemoryLogStore implements LogStore {
  private exchanges: ExchangeLog[] = [];

  private deleted = new Set<string>();
  private blockedHours = new Map<number, number>();
  private clicks = new Map<string, number>();
  private reviews = new Map<string, ReviewFlag[]>();

  async save(x: ExchangeLog) {
    if (!this.deleted.has(x.conversationId) && !this.exchanges.some(({ id }) => id === x.id)) {
      this.exchanges.push(structuredClone(x));
    }
  }

  async recentSaveFailures() {
    return { count: 0, last: null };
  }

  async *exportBatches(since: number) {
    const rows = this.exchanges.filter(x => x.at >= since).sort((a,b) => a.at - b.at || a.id.localeCompare(b.id));
    for (let start = 0; start < rows.length; start += 250) yield rows.slice(start, start + 250);
  }

  async countBlockedRequest() {
    const hour = Math.floor(Date.now() / 3600000) * 3600000;
    this.blockedHours.set(hour, (this.blockedHours.get(hour) ?? 0) + 1);
  }

  async recordResourceClick() {
    const day = dayKey(new Date());
    this.clicks.set(day, (this.clicks.get(day) ?? 0) + 1);
  }

  async deleteConversation(id: string) {
    this.deleted.add(id);
    this.exchanges = this.exchanges.filter((exchange) => exchange.conversationId !== id);
    this.reviews.delete(id);
  }

  async getReviewFlags(id: string) {
    return this.reviews.get(id) ?? [];
  }

  async setReviewFlags(id: string, flags: ReviewFlag[]) {
    if (this.exchanges.some(({ conversationId }) => conversationId === id)) this.reviews.set(id, [...flags]);
  }

  async listConversations(offset: number, limit: number) {
    const groups = new Map<string, ExchangeLog[]>();
    for (const x of this.exchanges) groups.set(x.conversationId, [...(groups.get(x.conversationId) ?? []), x]);
    const all = [...groups.entries()]
      .map(([id, xs]) => ({
        id,
        firstAt: xs[0].at,
        lastAt: xs[xs.length - 1].at,
        visitor: xs[0].visitor,
        firstQuestion: xs[0].question.slice(0, 300),
        messages: xs.length,
        costUsd: xs.reduce((n, x) => n + (Number.isFinite(x.costUsd) ? (x.costUsd ?? 0) : 0), 0),
        noRecs: xs.filter(isNoRec).length,
        errors: xs.filter((x) => x.status === "error").length,
        dropped: xs.reduce((n, x) => n + x.droppedIds.length, 0),
        rateLimited: xs.filter((x) => x.status === "rate_limited").length,
      }))
      .sort((a, b) => b.lastAt - a.lastAt);
    return { total: all.length, items: all.slice(offset, offset + limit) };
  }

  async getConversation(id: string) {
    return this.exchanges.filter((x) => x.conversationId === id);
  }

  async recentExchanges(limit: number) {
    return this.exchanges.slice(-limit).reverse();
  }

  async exchangesSince(since: number, max: number) {
    return this.exchanges.filter((x) => x.at >= since).slice(0, max);
  }

  async dailyStats(days: number, now = new Date()) {
    return lastDays(days, now).map((day) => {
      const xs = this.exchanges.filter((x) => dayKey(new Date(x.at)) === day);
      const firstOf = new Map<string, ExchangeLog>();
      for (const x of this.exchanges) if (!firstOf.has(x.conversationId)) firstOf.set(x.conversationId, x);
      const started = [...firstOf.values()].filter((x) => dayKey(new Date(x.at)) === day).length;
      return {
        day,
        messages: xs.filter((x) => x.status !== "rate_limited").length,
        conversations: started,
        costUsd: xs.reduce((n, x) => n + (Number.isFinite(x.costUsd) ? (x.costUsd ?? 0) : 0), 0),
        noRecs: xs.filter(isNoRec).length,
        errors: xs.filter((x) => x.status === "error").length,
        rateLimited: xs.filter((x) => x.status === "rate_limited").length + [...this.blockedHours].reduce((n, [at, hits]) => n + (dayKey(new Date(at)) === day ? hits : 0), 0),
        clicks: this.clicks.get(day) ?? 0,
      };
    });
  }

  async topItems(month: string) {
    const counts = new Map<string, { id: string; title: string; count: number }>();
    for (const x of this.exchanges) {
      if (monthKey(new Date(x.at)) !== month) continue;
      for (const c of cardsOf(x)) {
        const row = counts.get(c.id) ?? { id: c.id, title: c.title, count: 0 };
        row.count++;
        counts.set(c.id, row);
      }
    }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  }
}

// Most recent first.
function lastDays(days: number, now: Date): string[] {
  const out: string[] = [];
  for (let i = 0; i < days; i++) out.push(dayKey(new Date(now.getTime() - i * 24 * 60 * 60 * 1000)));
  return [...new Set(out)];
}
