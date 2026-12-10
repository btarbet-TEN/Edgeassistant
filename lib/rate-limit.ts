import { hashVisitor } from "./chat-log";
import { isReviewPreview } from "./config";
import { databaseScope, getDatabase } from "./database";

const HOURLY_LIMIT = isReviewPreview() ? 50 : 30;
export const DAILY_LIMIT = 100;

export const RATE_LIMIT_MESSAGE =
  `You've sent a lot of messages! To keep the assistant available for every member, there's a limit of ${HOURLY_LIMIT} messages an hour and ${DAILY_LIMIT} a day. Please check back a little later.`;

class MemoryLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  recent(key: string, now: number) {
    return (this.hits.get(key) ?? []).filter(t => t > now - this.windowMs);
  }

  static claim(key: string, windows: MemoryLimiter[]) {
    const now = Date.now();
    const recent = windows.map(window => window.recent(key, now));
    if (windows.some((window, i) => recent[i].length >= window.max)) return false;
    windows.forEach((window, i) => window.hits.set(key, [...recent[i], now]));
    return true;
  }
}

const hourly = new MemoryLimiter(HOURLY_LIMIT, 60 * 60 * 1000);
const daily = new MemoryLimiter(DAILY_LIMIT, 24 * 60 * 60 * 1000);
const login = new MemoryLimiter(10, 60 * 60 * 1000);

function requireLocalMode() {
  if (process.env.VERCEL === "1" && !isReviewPreview()) throw new Error("Supabase is required for shared rate limits.");
}

async function claimWindow(sql: NonNullable<ReturnType<typeof getDatabase>>, key: string, count: number, seconds: number) {
  const [row] = await sql<{ allowed: boolean }[]>`
    select edge_assistant.claim_rate_limit(${databaseScope()}, ${key}, ${count}, ${seconds}) as allowed
  `;
  return row?.allowed === true;
}

export async function checkRateLimit(visitor: string): Promise<boolean> {
  const sql = getDatabase();
  const kind = visitor.startsWith("click:") ? "click" : "chat";
  const key = kind + ":" + hashVisitor(visitor);
  if (sql) {
    const [row] = await sql<{ allowed: boolean }[]>`
      select edge_assistant.claim_chat_windows(${databaseScope()}, ${key}, ${HOURLY_LIMIT}, ${DAILY_LIMIT}) as allowed
    `;
    return row?.allowed === true;
  }
  requireLocalMode();
  return MemoryLimiter.claim(key, [hourly, daily]);
}

export async function checkLoginLimit(visitor: string): Promise<boolean> {
  const key = "login:" + hashVisitor(visitor);
  const sql = getDatabase();
  if (sql) return claimWindow(sql, key, 10, 3600);
  requireLocalMode();
  return MemoryLimiter.claim(key, [login]);
}

// The first X-Forwarded-For entry is the client address on Vercel.
export function visitorKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

const utcMonth = () => new Date().toISOString().slice(0, 7);
let localBudget = { month: "", used: 0 };

export async function reserveModelTurn(): Promise<boolean> {
  const month = utcMonth();
  const ceiling = Number(process.env.AI_MONTHLY_TURN_LIMIT ?? 6000);
  if (!Number.isSafeInteger(ceiling) || ceiling < 0) throw new Error("Invalid AI_MONTHLY_TURN_LIMIT.");
  if (!ceiling) return false;
  const sql = getDatabase();
  if (sql) {
    const rows = await sql`
      insert into edge_assistant.model_budgets (scope, month, used)
      values (${databaseScope()}, ${month}, 1)
      on conflict (scope, month) do update set used = model_budgets.used + 1
      where model_budgets.used < ${ceiling}
      returning used
    `;
    return rows.length > 0;
  }
  requireLocalMode();
  if (localBudget.month !== month) localBudget = { month, used: 0 };
  if (localBudget.used >= ceiling) return false;
  localBudget.used++;
  return true;
}
