import postgres from "postgres";

export type DatabaseJson = Parameters<ReturnType<typeof postgres>["json"]>[0];

const shared = globalThis as typeof globalThis & { edgeDatabase?: ReturnType<typeof postgres> };

export function getDatabase() {
  const url = process.env.SUPABASE_DATABASE_URL;
  if (!url) return null;
  const ca = process.env.SUPABASE_DATABASE_CA;
  return shared.edgeDatabase ??= postgres(url, {
    // Supabase's transaction pooler multiplexes these short-lived connections.
    prepare: false,
    ssl: ca ? { ca, rejectUnauthorized: true } : undefined,
    max: 2,
    idle_timeout: 20,
    connect_timeout: 5,
  });
}

export function databaseScope() {
  return process.env.VERCEL_ENV === "production" ? "production"
    : process.env.VERCEL_ENV === "preview" ? "preview" : "development";
}
