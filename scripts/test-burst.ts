import { randomUUID } from "node:crypto";

const origin = new URL(process.env.APP_ORIGIN ?? "http://127.0.0.1:3000").origin;
const live = process.argv.includes("--live");
const local = new URL(origin).hostname === "127.0.0.1";
const prompts = [
  "Where can I find recorder song notation?",
  "Do you have a workshop on sixth-grade musical storytelling?",
  "Which resources are in the December lesson planning menu?",
];

async function burst(size: number) {
  const results = await Promise.all(Array.from({ length: size }, async (_, index) => {
    const start = performance.now();
    try {
      const requestHeaders = new Headers({ Origin: origin, "Content-Type": "application/json" });
      if (local) requestHeaders.set("X-Forwarded-For", `192.0.2.${index + 1}`);
      const response = await fetch(origin + "/api/chat", {
        headers: requestHeaders,
        method: "POST",
        signal: AbortSignal.timeout(65_000),
        body: JSON.stringify({
          conversationId: randomUUID(),
          messages: [{ role: "user", content: live ? prompts[index % prompts.length] : "The workshop link is broken." }],
        }),
      });
      const body = await response.text();
      const code = !response.ok ? String(response.status) : body.includes('"type":"error"') ? "assistant-error" : "ok";
      return { ms: performance.now() - start, code };
    } catch {
      return { ms: performance.now() - start, code: "transport-error" };
    }
  }));

  const times = results.map(({ ms }) => ms).sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(times[Math.ceil(times.length * p) - 1]);
  const outcomes: Record<string, number> = {};
  for (const { code } of results) outcomes[code] = (outcomes[code] ?? 0) + 1;
  console.log(JSON.stringify({ concurrent: size, p50Ms: percentile(0.5), p95Ms: percentile(0.95), outcomes }));
  return outcomes.ok === size;
}

async function main() {
  console.log(live ? "Live search requests" : "Support-route smoke test");
  for (const size of [10, 25, 50]) {
    if (!(await burst(size))) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
