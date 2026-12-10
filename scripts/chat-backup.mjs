import { once } from "node:events";
import { createInterface } from "node:readline";
import postgres from "postgres";

const mode = process.argv[2];
if (!["export", "restore"].includes(mode)) throw new Error("Choose export or restore.");
const url = mode === "export" ? process.env.SUPABASE_DATABASE_URL : process.env.RESTORE_DATABASE_URL;
if (!url) throw new Error("The database connection is missing.");
if (mode === "restore" && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Restore into a fresh local database with the EDGE schema installed.");
}
if (mode === "export" && process.stdout.isTTY) throw new Error("Pipe the archive into encryption.");
const sql = postgres(url, { prepare: false, max: 1, connect_timeout: 10,
  ssl: process.env.SUPABASE_DATABASE_CA && mode === "export" ? { ca: process.env.SUPABASE_DATABASE_CA, rejectUnauthorized: true } : undefined });
const tables = ["conversations", "exchanges"];
const format = "edge-production-chats-v1";

async function write(value) {
  if (!process.stdout.write(JSON.stringify(value) + "\n")) await once(process.stdout, "drain");
}

async function backup(tx) {
  await write({ format });
  const counts = {};
  for (const table of tables) {
    let count = 0;
    const query = tx`select to_jsonb(t) as data from edge_assistant.${tx(table)} t where scope = 'production' order by id`;
    for await (const batch of query.cursor(200)) {
      for (const { data } of batch) { await write({ table, data }); count++; }
    }
    counts[table] = count;
  }
  await write({ counts });
}

async function restore(tx) {
  await tx`lock table edge_assistant.conversations, edge_assistant.exchanges in access exclusive mode`;
  const [row] = await tx`select exists(select from edge_assistant.conversations) or exists(select from edge_assistant.exchanges) as occupied`;
  if (row.occupied) throw new Error("Restore requires empty chat tables.");
  const counts = { conversations: 0, exchanges: 0 };
  let header = false, complete = false;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const item = JSON.parse(line);
    if (!header) {
      if (item.format !== format) throw new Error("Unknown archive format.");
      header = true;
    } else if (complete) {
      throw new Error("Unexpected trailing record.");
    } else if (item.counts) {
      if (!tables.every(t => item.counts[t] === counts[t])) throw new Error("Archive count mismatch.");
      complete = true;
    } else {
      if (!tables.includes(item.table) || item.data?.scope !== "production") throw new Error("Unexpected record.");
      await tx`insert into edge_assistant.${tx(item.table)} select * from jsonb_populate_record(null::edge_assistant.${tx(item.table)}, ${tx.json(item.data)})`;
      counts[item.table]++;
    }
  }
  if (!complete) throw new Error("Incomplete archive.");
  return counts;
}

try {
  if (mode === "export") await sql.begin("isolation level repeatable read read only", backup);
  else console.log("Restored chat rows", await sql.begin(restore));
} catch {
  // Postgres error details can include the contents of a row.
  console.error("Chat archive operation failed.");
  process.exitCode = 1;
} finally {
  await sql.end();
}
