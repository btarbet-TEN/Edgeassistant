import { buildPromptText, isReportedBrokenMemberUrl, type Catalog } from "./catalog";
import { bestSnippet, keywords } from "./transcripts";

type SearchRow = { id: string; title: Set<string>; description: Set<string>; transcript: Set<string>; menuMonth?: string };
const indexes = new WeakMap<Catalog, SearchRow[]>();
const months = new Set("january february march april may june july august september october november december".split(" "));
const modifiers = new Set(
  "kindergarten grade grades year years first second third fourth fifth sixth elementary lessons lesson class classes planning plan unit concepts concept find get show going beginning end minutes minute activities activity simple fun four three two week weeks early today exclusive looking something am we go going training already includes includes including onto get does build them actually resourses".split(" "),
);
const formats = new Set(["notation", "slides", "printable", "worksheet"]);

function normalize(text: string) {
  return text.toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\bstory\s*tell?i+ng\b|\b(?:tells?|telling)\s+(?:a\s+)?stor(?:y|ies)\b/g, "storytelling")
    .replace(/\bdo[\s,-]+re[\s,-]+(?:and[\s,-]+)?mi\b/g, "solfege")
    .replace(/\bsolf[èé]ge\b/g, "solfege")
    .replace(/\bpitches\b/g, "pitch")
    .replace(/\bplay[\s-]+alongs?\b/g, "playalong");
}

function terms(text: string) {
  return new Set(normalize(text).match(/[a-z0-9]+/g) ?? []);
}

function matches(words: Set<string>, term: string) {
  return words.has(term) || words.has(term + "s") || (term.endsWith("s") && words.has(term.slice(0, -1)));
}

function queryTerms(text: string) {
  return keywords(normalize(text), Number.POSITIVE_INFINITY)
    .filter((term) => !modifiers.has(term) && !months.has(term) && !/^\d/.test(term)).slice(0, 12);
}

export function retrieve(catalog: Catalog, current: string, prior: string[]) {
  let index = indexes.get(catalog);
  if (!index) {
    index = [...catalog.items.values()].map((item) => {
      const title = terms(item.title);
      return {
        id: item.id,
        title,
        description: terms(item.description),
        transcript: terms(catalog.transcripts.get(item.id) ?? ""),
        menuMonth: /^Lesson Planning Menu\b/i.test(item.title) ? [...title].find((word) => months.has(word)) : undefined,
      };
    });
    indexes.set(catalog, index);
  }

  const text = normalize(current);
  const negative = text.match(/\b(?:don'?t|do not) need\s+([a-z0-9-]+)(?:\s+help)?\b/g) ?? [];
  const excluded = negative.flatMap((phrase) => phrase.match(/\bneed\s+([a-z0-9-]+)/)?.slice(1) ?? []);
  const requested = queryTerms(negative.reduce((remaining, phrase) => remaining.replace(phrase, ""), text));
  const requiredFormats = requested.filter((term) => formats.has(term));
  if (/\b(?:sheet music|(?:get|find|send|give).*?the music (?:to|for) (?:those|these|that|the))\b/.test(text)) {
    requiredFormats.push("notation");
  }
  const topics = requested.filter((term) => !formats.has(term) && term !== "google");
  const isFollowUp = topics.length <= 1 || requiredFormats.length > 0 || /\b(?:go with|those|same|instead|what about|more like)\b/.test(text);
  if (isFollowUp && topics.includes("storytelling") &&
      prior.slice(-3).some((turn) => /\bgoogle slides\b/i.test(turn)) &&
      !/\b(?:without|don'?t need|no longer need)\b.*\bslides\b/.test(text)) {
    requiredFormats.push("slides");
  }
  const previousTopic = isFollowUp
    ? prior.slice(-3).reverse().map(queryTerms).find((list) => list.some((term) => !formats.has(term))) ?? []
    : [];
  const context = previousTopic.filter((term) => !topics.includes(term) && !formats.has(term) && !excluded.includes(term));
  const month = [...terms(text)].find((word) => months.has(word));
  const wantsMenu = Boolean(month && /\b(?:plan|planning|menu)\b/i.test([current, prior.at(-1) ?? ""].join(" ")));
  const evidence = [...topics, ...context];
  const namedRepertoire = evidence.filter((term) => term === "nutcracker");
  const stageTopics = topics.filter((term) => term === "broadway" || term === "opera");
  const asksAboutStorytelling = topics.includes("storytelling") && (prior.length > 0 || /\b(?:music tells?|through music)\b/.test(current.toLowerCase()));
  const score = (row: SearchRow, term: string) =>
    matches(row.title, term) ? 6 : matches(row.description, term) ? 3 : matches(row.transcript, term) ? 1 : 0;
  const matchingMenu = wantsMenu && index.some((row) => row.menuMonth === month);
  const topicCandidates = index.map((row) => {
    if (isReportedBrokenMemberUrl(catalog.items.get(row.id)!.url)) return { row, score: 0 };
    if (matchingMenu) return { row, score: row.menuMonth === month ? 100 : 0 };
    if (namedRepertoire.some((term) => !score(row, term))) return { row, score: 0 };
    if (stageTopics.length && !stageTopics.some((term) => score(row, term) >= 3)) return { row, score: 0 };
    if (asksAboutStorytelling && !topics.some((term) => /^transitions?$/.test(term)) && matches(row.title, "transition")) {
      return { row, score: 0 };
    }
    // A passing anecdote in a workshop transcript does not establish its teaching topic.
    if (asksAboutStorytelling && !["storytelling", "story", "stories", "narrative", "storybook"].some(
      (term) => matches(row.title, term) || matches(row.description, term),
    )) return { row, score: 0 };
    if (excluded.some((term) => matches(row.title, term))) return { row, score: 0 };
    if (row.menuMonth && (month ? row.menuMonth !== month : topics.some((term) => term !== "menu"))) {
      return { row, score: 0 };
    }
    if (requiredFormats.some((term) => score(row, term) < 3)) return { row, score: 0 };

    const matched = topics.filter((term) => score(row, term) > 0);
    const contextScore = context.reduce((sum, term) => sum + score(row, term), 0);
    if (topics.length ? matched.length < Math.ceil(topics.length / 2) : !contextScore) return { row, score: 0 };
    // Broad context may break ties, but cannot replace evidence for the current topic.
    const relevant = matched.reduce((sum, term) => sum + score(row, term), 0);
    return { row, score: relevant + 0.35 * contextScore };
  });
  const ranked = topicCandidates.filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id)).slice(0, 8);

  const items = new Map(ranked.map(({ row }) => [row.id, catalog.items.get(row.id)!]));
  const excerpts = ranked.filter(({ row }) => catalog.transcripts.has(row.id)).slice(0, 3).map(({ row }) => ({
    id: row.id,
    snippet: bestSnippet(catalog.transcripts.get(row.id)!, evidence).replace(/https?:\/\/\S+/gi, ""),
  }));
  const exactMenu = matchingMenu && items.size === 1 && !/\b20\d{2}\b/.test(text)
    ? items.values().next().value
    : undefined;
  const unavailableMenu = matchingMenu && !items.size ? month : undefined;
  return { items, excerpts, exactMenu, unavailableMenu, promptText: buildPromptText(items) };
}
