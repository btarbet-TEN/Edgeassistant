import { readFile } from "node:fs/promises";
import { getCatalog, isReportedBrokenMemberUrl, memberUrl, type CatalogItem } from "../lib/catalog";
import { loadEnvFile } from "./env";

loadEnvFile();

async function check(item: CatalogItem) {
  const base = { id: item.id, title: item.title };
  if (!memberUrl(item.url)) return { ...base, result: "unapproved-or-invalid-url" };
  const reportedBroken = isReportedBrokenMemberUrl(item.url);
  try {
    const res = await fetch(item.url, { redirect: "manual", signal: AbortSignal.timeout(8_000) });
    await res.body?.cancel();
    const status = res.status;
    const result = reportedBroken ? "withheld-reported-broken"
      : status === 404 || status === 410 ? "broken"
      : status === 401 || status === 403 ? "member-access-unverified"
      : status >= 300 && status < 400 ? "redirect-review-needed"
      : res.ok ? "responded-member-access-unverified" : "request-failed";
    return { ...base, status, result };
  } catch {
    return { ...base, result: reportedBroken ? "withheld-reported-broken" : "request-failed" };
  }
}

async function main() {
  const catalogPath = process.env.LINK_TEST_CATALOG_FILE;
  const only = process.argv[2]?.toLowerCase();
  const items: CatalogItem[] = catalogPath
    ? JSON.parse(await readFile(catalogPath, "utf8"))
    : [...(await getCatalog()).items.values()];
  const selected = only ? items.filter((item) => item.title.toLowerCase().includes(only)) : items;
  if (!selected.length) throw new Error("No matching catalog records.");
  const results = [];
  for (let i = 0; i < selected.length; i += 3) {
    results.push(...await Promise.all(selected.slice(i, i + 3).map(check)));
  }
  for (const result of results) console.log(JSON.stringify(result));
  if (results.some(({ result }) => /^(?:broken|request-failed|withheld|unapproved)/.test(result))) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
