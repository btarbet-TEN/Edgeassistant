import assert from "node:assert/strict";
import { test } from "node:test";
import { memberUrl, type Catalog, type CatalogItem } from "../lib/catalog";
import { retrieve } from "../lib/retrieve";
import { CERTIFICATE_FORM, supportReply } from "../lib/support";

test("follow-up retrieval uses prior context and uses transcript terms only for ranking", () => {
  const items: CatalogItem[] = [
    { id: "dec", kind: "Resource", title: "December Lesson Planning Menu", author: "", description: "Activities for fourth grade", url: "https://thatmusicteacher.thrivecart.com/l/menu" },
    { id: "story", kind: "Workshop", title: "Music and Movement", author: "", description: "Movement activities", url: "https://thatmusicteacher.thrivecart.com/l/story" },
    { id: "other", kind: "Resource", title: "Sub Plans", author: "", description: "", url: "https://thatmusicteacher.thrivecart.com/l/sub-plans" },
  ];
  const catalog: Catalog = {
    items: new Map(items.map((item) => [item.id, item])),
    transcripts: new Map([["story", "Opening remarks. Here is a storytelling activity. " + "Content. ".repeat(200)]]),
    loadedAt: Date.now(),
    promptText: "",
  };
  assert.deepEqual([...retrieve(catalog, "What about fourth grade?", ["December planning menu"]).items.keys()], ["dec"]);
  const workshop = retrieve(catalog, "storytelling workshop", []);
  assert.deepEqual(workshop.transcriptMatches, ["story"]);
  assert.ok(!JSON.stringify(workshop).includes("Opening remarks"));
  assert.ok(!workshop.promptText.includes("thrivecart.com"));
  assert.equal(retrieve(catalog, "bassoon", []).items.size, 0);
});

test("resource links default to the member host and support routes are deterministic", () => {
  assert.equal(memberUrl("https://thatmusicteacher.thrivecart.com/l/sample"), "https://thatmusicteacher.thrivecart.com/l/sample");
  assert.equal(memberUrl("https://drive.google.com/file/d/public"), null);
  assert.equal(memberUrl("https://thatmusicteacher.thrivecart.com@invalid.example/l/sample"), null);
  assert.ok(supportReply("How do I get a certificate?")?.includes(CERTIFICATE_FORM));
  assert.ok(supportReply("This link doesn't open")?.includes("hello@tarbeteducationnetwork.com"));
  assert.equal(supportReply("Do you have recorder notation?"), undefined);
});

test("an explicit planning month stays pinned and notation requires format evidence", () => {
  const rows: CatalogItem[] = [
    { id: "jan", kind: "Resource", title: "Lesson Planning Menu - January", author: "", description: "Action songs for kindergarten and movement", url: "https://thatmusicteacher.thrivecart.com/l/jan" },
    { id: "dec", kind: "Resource", title: "Lesson Planning Menu - December", author: "", description: "Options for fifth grade", url: "https://thatmusicteacher.thrivecart.com/l/dec" },
    { id: "pack", kind: "Resource", title: "Action Song Pack", author: "", description: "Songs for kindergarten", url: "https://thatmusicteacher.thrivecart.com/l/pack" },
  ];
  const catalog: Catalog = {
    items: new Map(rows.map((row) => [row.id, row])),
    transcripts: new Map(),
    promptText: "",
    loadedAt: Date.now(),
  };
  const monthly = retrieve(catalog, "I need it for December", ["Can you help me plan for fifth grade?"]);
  assert.deepEqual([...monthly.items.keys()], ["dec"]);
  assert.equal(monthly.exactMenu?.id, "dec");
  assert.equal(retrieve(catalog, "Could you get me the music to those two songs?", ["I want action songs for kindergarten"]).items.size, 0);
  assert.equal(retrieve(catalog, "Nutcracker movement", []).items.size, 0);
  assert.match(supportReply("The links should work from here, but do not") ?? "", /hello@tarbeteducationnetwork\.com/);
});

test("Do, Re and Mi wording finds solfège teaching materials", () => {
  const item: CatalogItem = {
    id: "solfege",
    kind: "Resource",
    title: "An Interactive Solfège Lesson",
    author: "",
    description: "Students practice pitches and learn the solfege for the song.",
    url: "https://thatmusicteacher.thrivecart.com/l/solfege",
  };
  const catalog: Catalog = {items: new Map([[item.id, item]]), transcripts: new Map(), promptText: "", loadedAt: Date.now()};
  assert.deepEqual([...retrieve(catalog, "A resource to help year 3 students with pitches Do, Re and Mi", []).items.keys()], ["solfege"]);
});

test("a sixth-grade musical storytelling follow-up excludes a classroom-transitions anecdote", () => {
  const item: CatalogItem = {
    id: "transition",
    kind: "Workshop",
    title: "Improving Lesson Transitions",
    author: "",
    description: "Classroom routines and movement transitions, including storytelling and slides.",
    url: "https://thatmusicteacher.thrivecart.com/l/transitions",
  };
  const catalog: Catalog = {
    items: new Map([[item.id, item]]), transcripts: new Map([[item.id, "I sometimes use storytelling as a transition."]]),
    promptText: "", loadedAt: Date.now(),
  };
  assert.equal(retrieve(catalog, "How music tells a story", ["I need 6th grade Google Slides on musical storytelling"]).items.size, 0);
});

test("a Broadway or opera request requires evidence of the stage topic", () => {
  const item: CatalogItem = {
    id: "percussion",
    kind: "Workshop",
    title: "Instant Improvisation with Rhythmic Building Blocks",
    author: "",
    description: "Improvisation with play-along percussion and Orff activities.",
    url: "https://thatmusicteacher.thrivecart.com/l/percussion",
  };
  const catalog: Catalog = {
    items: new Map([[item.id, item]]), transcripts: new Map([[item.id, "For comparison, I studied opera."]]),
    promptText: "", loadedAt: Date.now(),
  };
  assert.equal(retrieve(catalog, "Find Broadway or opera lessons with play-along percussion or Orff", []).items.size, 0);
});

test("reporting an unsuitable resource does not route to technical support", () => {
  assert.equal(supportReply("Find me Broadway or opera lessons with play-along percussion or Orff activities. A general percussion resource won’t work for me."), undefined);
  assert.match(supportReply("This resource link won’t open.") ?? "", /hello@tarbeteducationnetwork\.com/);
});

test("the reported December URL is withheld and an Airtable correction can restore the card", () => {
  const item: CatalogItem = {
    id: "december", kind: "Resource", title: "Lesson Planning Menu - December", author: "", description: "",
    url: "https://thatmusicteacher.thrivecart.com/l/elementary-music-edge/lesson-plan-menu-december-2025/",
  };
  const build = (row: CatalogItem): Catalog => ({
    items: new Map([[row.id, row]]), transcripts: new Map(), promptText: "", loadedAt: Date.now(),
  });
  const removed = retrieve(build(item), "Where is the December Lesson Planning Menu?", []);
  assert.equal(removed.unavailableMenu, "december");
  assert.equal(removed.items.size, 0);
  const restored = retrieve(build({ ...item, url: "https://thatmusicteacher.thrivecart.com/l/december-corrected/" }), "Where is the December Lesson Planning Menu?", []);
  assert.equal(restored.unavailableMenu, undefined);
  assert.equal(restored.exactMenu?.id, item.id);
});
