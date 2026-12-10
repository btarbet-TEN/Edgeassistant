import {
  AIRTABLE_BASE_ID,
  CATALOG_TTL_MS,
  MASTERCLASSES_TABLE,
  RESOURCES_TABLE,
  isReviewPreview,
} from "./config";
import { gzipSync, gunzipSync } from "node:zlib";
import { waitUntil } from "@vercel/functions";
import { createHash } from "node:crypto";
import { databaseScope, getDatabase } from "./database";

export type ItemKind = "Resource" | "Workshop";

export interface CatalogItem {
  id: string;
  kind: ItemKind;
  title: string;
  author: string;
  description: string;
  url: string;
}

export interface Catalog {
  items: Map<string, CatalogItem>;
  // Workshop record ID -> transcript. Server-only; never sent to Claude in
  // full or to the browser.
  transcripts: Map<string, string>;
  // Text block sent to Claude inside the cached prompt prefix. No URLs, no
  // transcripts.
  promptText: string;
  loadedAt: number;
}

interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

type Snapshot = { items: CatalogItem[]; transcripts: [string, string][]; loadedAt: number };
function snapshotKey() {
  const policy = [
    process.env.AIRTABLE_CATALOG_SCOPE,
    process.env.AIRTABLE_RESOURCES_APPROVED_VIEW,
    process.env.AIRTABLE_MASTERCLASSES_APPROVED_VIEW,
    process.env.APPROVED_MEMBER_LINK_ORIGINS,
  ];
  return "edge:catalog:v2:" + createHash("sha256").update(JSON.stringify(policy)).digest("hex").slice(0, 16);
}
let cached: Catalog | null = null;
let retryAfter = 0;
let inFlight: Promise<Catalog> | null = null;

export async function getCatalog(): Promise<Catalog> {
  if (cached && (Date.now() - cached.loadedAt < CATALOG_TTL_MS || Date.now() < retryAfter)) return cached;
  if (!inFlight) {
    inFlight = refreshCatalog()
      .then((catalog) => {
        cached = catalog;
        return catalog;
      })
      .catch((err) => {
        // Keep serving the last good catalog if Airtable has a hiccup.
        retryAfter = Date.now() + 60_000;
        if (cached) {
          console.error("Airtable refresh failed; serving cached catalog:", errorMessage(err));
          return cached;
        }
        throw err;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  if (cached && getDatabase()) {
    waitUntil(inFlight);
    return cached;
  }
  return inFlight;
}

async function refreshCatalog(): Promise<Catalog> {
  const sql = getDatabase();
  if (!sql) return loadCatalog();
  const scope = databaseScope();
  const key = snapshotKey();
  return sql.begin(async tx => {
    const readSnapshot = async () => {
      const [row] = await tx<{ body: string | Snapshot }[]>`
        select body from edge_assistant.catalog_snapshots
        where scope = ${scope} and cache_key in (${key}, ${key.replace(":v2:", ":v1:")})
        and loaded_at > ${cached?.loadedAt ?? 0} order by loaded_at desc limit 1
      `;
      if (!row) return;
      const snapshot: Snapshot = typeof row.body === "string"
        ? JSON.parse(gunzipSync(Buffer.from(row.body, "base64")).toString("utf8"))
        : row.body;
      const items = new Map(snapshot.items.filter(item => memberUrl(item.url)).map(item => [item.id, item]));
      const transcripts = new Map(snapshot.transcripts.filter(([id]) => items.has(id)));
      cached = { items, transcripts, loadedAt: snapshot.loadedAt, promptText: buildPromptText(items) };
    };
    await readSnapshot();
    if (cached && Date.now() - cached.loadedAt < CATALOG_TTL_MS) return cached;

    const lockName = scope + "/" + key;
    const [lock] = await tx`select pg_try_advisory_xact_lock(hashtextextended(${lockName}, 0)) as acquired`;
    if (!lock.acquired) {
      if (cached) {
        retryAfter = Date.now() + 3_000;
        return cached;
      }
      // Cold readers need the winning transaction to publish the first snapshot.
      await tx`set local lock_timeout = '25s'`;
      await tx`select pg_advisory_xact_lock(hashtextextended(${lockName}, 0))`;
    }
    // Another instance may have published in between our first read and lock.
    await readSnapshot();
    if (cached && Date.now() - cached.loadedAt < CATALOG_TTL_MS) return cached;
    const catalog = await loadCatalog();
    const body: Snapshot = {
      items: [...catalog.items.values()], transcripts: [...catalog.transcripts], loadedAt: catalog.loadedAt,
    };
    await tx`
      insert into edge_assistant.catalog_snapshots (scope, cache_key, loaded_at, body)
      values (${scope}, ${key}, ${catalog.loadedAt}, ${tx.json(gzipSync(JSON.stringify(body)).toString("base64"))})
      on conflict (scope, cache_key) do update set loaded_at = excluded.loaded_at, body = excluded.body
    `;
    return catalog;
  });
}

async function loadCatalog(): Promise<Catalog> {
  const reviewSnapshot = process.env.AIRTABLE_REVIEW_SNAPSHOT;
  if (isReviewPreview() && !process.env.AIRTABLE_TOKEN && reviewSnapshot) {
    const source: CatalogItem[] = JSON.parse(gunzipSync(Buffer.from(reviewSnapshot, "base64")).toString("utf8"));
    const items = new Map(source.filter((row) => row.title && memberUrl(row.url)).map((row) => [row.id, row]));
    return { items, transcripts: new Map(), promptText: buildPromptText(items), loadedAt: Date.now() };
  }
  const r = RESOURCES_TABLE.fields;
  const m = MASTERCLASSES_TABLE.fields;
  const fullBase = process.env.AIRTABLE_CATALOG_SCOPE === "base";
  const resourceView = fullBase ? undefined : process.env.AIRTABLE_RESOURCES_APPROVED_VIEW?.trim();
  const workshopView = fullBase ? undefined : process.env.AIRTABLE_MASTERCLASSES_APPROVED_VIEW?.trim();
  if (process.env.VERCEL === "1" && !fullBase && (!resourceView || !workshopView)) {
    throw new Error("Configure the two member-approved Airtable views.");
  }
  const [resources, workshops] = await Promise.all([
    fetchAllRecords(RESOURCES_TABLE.id, [r.title, r.author, r.description, r.url], resourceView),
    fetchAllRecords(MASTERCLASSES_TABLE.id, [m.title, m.presenter, m.description, m.url, m.transcript], workshopView),
  ]);

  const items = new Map<string, CatalogItem>();
  const transcripts = new Map<string, string>();

  for (const rec of resources) {
    const item = toItem(rec, "Resource", r.title, r.author, r.description, r.url);
    if (item) items.set(item.id, item);
  }
  for (const rec of workshops) {
    const item = toItem(rec, "Workshop", m.title, m.presenter, m.description, m.url);
    if (!item) continue;
    items.set(item.id, item);
    const transcript = asText(rec.fields[m.transcript]);
    if (transcript) transcripts.set(item.id, transcript);
  }

  return { items, transcripts, promptText: buildPromptText(items), loadedAt: Date.now() };
}

export function toItem(
  rec: AirtableRecord,
  kind: ItemKind,
  titleField: string,
  authorField: string,
  descriptionField: string,
  urlField: string,
): CatalogItem | null {
  const url = memberUrl(asText(rec.fields[urlField]));
  const title = asText(rec.fields[titleField]);
  // Records without a URL can't be linked, so they're left out entirely.
  if (!url || !title) return null;
  return {
    id: rec.id,
    kind,
    title,
    author: asText(rec.fields[authorField]),
    description: asText(rec.fields[descriptionField]),
    url,
  };
}

// Sorted so the text is byte-identical between loads when nothing changed in
// Airtable; any difference would invalidate the prompt cache.
export function buildPromptText(items: Map<string, CatalogItem>): string {
  const sorted = [...items.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
  const lines = [`CATALOG (${sorted.length} items)`, ""];
  for (const item of sorted) {
    lines.push(`ID: ${item.id}`);
    lines.push(`Type: ${item.kind}`);
    lines.push(`Title: ${oneLine(item.title)}`);
    if (item.author) lines.push(`${item.kind === "Workshop" ? "Presenter" : "Author"}: ${oneLine(item.author)}`);
    if (item.description) lines.push(`Description: ${oneLine(stripUrls(item.description)).slice(0, 800)}`);
    lines.push("");
  }
  return lines.join("\n").trim();
}

// Reported by a signed-in reviewer. Matching the URL rather than the record
// lets a corrected destination flow through with the next Airtable refresh.
const reportedBrokenMemberUrls = new Set([
  "https://thatmusicteacher.thrivecart.com/l/elementary-music-edge/lesson-plan-menu-december-2025/",
]);

export function isReportedBrokenMemberUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return reportedBrokenMemberUrls.has(`${url.origin}${url.pathname.replace(/\/?$/, "/")}`);
  } catch {
    return false;
  }
}

export function memberUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const allowed = new Set([
      "https://thatmusicteacher.thrivecart.com",
      ...(process.env.APPROVED_MEMBER_LINK_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean),
    ]);
    if (url.protocol === "https:" && !url.username && !url.password && allowed.has(url.origin) && (url.origin === "https://thatmusicteacher.thrivecart.com" ? url.pathname.startsWith("/l/") : url.pathname !== "/")) {
      return url.href;
    }
  } catch {
    // Airtable can contain blank or malformed links.
  }
  return null;
}

async function fetchAllRecords(tableId: string, fieldIds: string[], view?: string): Promise<AirtableRecord[]> {
  const token = process.env.AIRTABLE_TOKEN;
  if (!token) throw new Error("AIRTABLE_TOKEN is not set");

  const records: AirtableRecord[] = [];
  let offset: string | undefined;
  do {
    const params = new URLSearchParams({ pageSize: "100", returnFieldsByFieldId: "true" });
    if (view) params.set("view", view);
    for (const f of fieldIds) params.append("fields[]", f);
    if (offset) params.set("offset", offset);
    const res = await fetch(`https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${tableId}?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`Airtable ${tableId} responded ${res.status}`);
    const body = (await res.json()) as { records: AirtableRecord[]; offset?: string };
    records.push(...body.records);
    offset = body.offset;
  } while (offset);
  return records;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(", ");
  if (value && typeof value === "object" && "name" in value) return asText((value as { name: unknown }).name);
  return "";
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// Descriptions are member-facing Markdown and may contain links. Claude must
// never see a URL it could copy, so strip them here too.
function stripUrls(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "");
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
