import { test } from "node:test";
import assert from "node:assert/strict";
import { CATEGORIES, countsAsSpending, UNCATEGORISED } from "../src/lib/categories";
import { type AskEntry, type LedgerQuery, queryLedger } from "../src/lib/ask/query";
import { categoryYear, comparisonFigures, monthlyAverage, monthPeaks, stackScale } from "../src/lib/category-stats";
import { reportedExpense } from "../src/lib/entry-split";
import { formatReceiptNotes, parseReceiptNotes, receiptUserNotes } from "../src/lib/receipt";
import { monthPeriod, summariseReview, yearPeriod } from "../src/lib/review";
import { deliverReviewPages } from "../src/lib/review-delivery";
import { renderReviewSvgs } from "../src/lib/review-image";
import { fetchTransactionWindow, filtersFromParams, filtersToQuery } from "../src/lib/transaction-filters";
import { categoriseExpense } from "../src/lib/categorise";
import { buildNotificationEmbed } from "../src/lib/discord";
import { MAIN_EXPENSE } from "../src/lib/main-expense";
import { prisma } from "../src/lib/db";

const sum = (rows: { amountCents: number }[]) => rows.reduce((a, r) => a + r.amountCents, 0);
const expense = (category: string | null, amount: number, item = "Example", day = "2026-03-01") => ({
  id: 1, category, item, date: new Date(day), notes: null, type: "expense" as const,
  totalAmountCents: amount, transferJson: null,
  payersJson: [{ userId: 1, amountCents: amount }],
  sharesJson: [{ userId: 2, amountCents: amount }],
  lines: [{ userId: 1, amount }, { userId: 2, amount: -amount }],
});

test("old multi-payer and under-recorded expenses reconstruct to the cent", () => {
  const legacy = { ...expense("Groceries", 18001), payersJson: null, sharesJson: null,
    lines: [8500, 3500, -3000, -3000, -3000, -3000].map((amount, i) => ({ userId: i + 1, amount })) };
  const split = reportedExpense(legacy);
  assert.deepEqual(split.payers.map(p => p.amountCents), [11501, 6500]);
  assert.equal(sum(split.shares), 18001);
  const under = { ...legacy, totalAmountCents: 5000 };
  const stats = summariseReview(yearPeriod(2026), [legacy, under])!;
  assert.equal(stats.spentCents, 30001);
  assert.equal(stats.estimatedSplits, 2);
  assert.equal(sum(stats.spenders), stats.spentCents);
  assert.equal(sum(stats.payers), stats.spentCents);
  assert.equal(sum(stats.categories), stats.spentCents);
});

test("manual category filters round-trip even with ampersands", () => {
  for (const category of [...CATEGORIES, "none" as const]) {
    const f = { category, from: "2026-01-01", q: "food" };
    assert.deepEqual(filtersFromParams(new URLSearchParams(filtersToQuery(f))), f);
  }
  assert.deepEqual(filtersFromParams(new URLSearchParams("category=invalid")), {});
});

test("the 21st unlabelled expense moves into view after one of the first 20 is labelled", async t => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ id: i + 1 }));
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const params = new URL(input, "http://local.invalid").searchParams;
    assert.equal(params.get("category"), "none");
    const start = Number(params.get("offset"));
    return Response.json({ transactions: rows.slice(start, start + Number(params.get("limit"))),
      total: rows.length, uncategorised: rows.length });
  });
  const window = () => fetchTransactionWindow({ category: "none" }, 20);
  assert.equal((await window()).transactions.at(-1)?.id, 20);
  rows.shift();
  const refreshed = await window();
  assert.equal(refreshed.uncategorised, 20);
  assert.deepEqual(refreshed.transactions, rows);
});

test("classification checks the original blank expense version before reading and saving", async t => {
  const original = Object.getOwnPropertyDescriptor(prisma, "transaction");
  const oldKey = process.env.ANTHROPIC_API_KEY;
  const updatedAt = new Date();
  const entry = expense(null, 500, "Dinner");
  const expected = { id: entry.id, ...MAIN_EXPENSE, updatedAt, category: null };
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  // No real credentials, database or API calls in this suite.
  t.after(() => {
    if (original) Object.defineProperty(prisma, "transaction", original);
    else Reflect.deleteProperty(prisma, "transaction");
    if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = oldKey;
  });
  process.env.ANTHROPIC_API_KEY = "test-only";
  Object.defineProperty(prisma, "transaction", { configurable: true, value: {
    findUnique: async (q: unknown) => { reads.push(q); return entry; },
    findMany: async () => [],
    updateMany: async (q: unknown) => { writes.push(q); return { count: 0 }; },
  } });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    type: "message", role: "assistant", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: "text", text: JSON.stringify({ category: "Food & Restaurants" }) }],
  }));
  await categoriseExpense(entry.id, updatedAt);
  assert.deepEqual(reads, [{ where: expected }]);
  assert.deepEqual(writes, [{
    where: { ...expected, item: entry.item, notes: entry.notes, date: entry.date, totalAmountCents: entry.totalAmountCents },
    data: { category: "Food & Restaurants" },
  }]);
});

test("Discord shows saved expense categories and omits blank labels on creates and edits", () => {
  const data = { item: "Lunch", date: "2026-03-01", notes: null, totalAmountCents: 500, createdById: 1,
    payers: [{ userId: 1, amountCents: 500 }], shares: [{ userId: 2, amountCents: 500 }] };
  for (const type of ["expense", "edited_expense"] as const) {
    const heading = type === "expense" ? "New expense" : "Edited expense";
    const embed = (category?: string | null, tripName?: string) =>
      buildNotificationEmbed({ ...data, type, category, tripName });
    assert.equal(embed("Food & Restaurants").author?.name, `${heading} · Food & Restaurants`);
    assert.equal(embed("Konbini & Vending", "Japan 2026").author?.name, `${heading} · Konbini & Vending · Japan 2026`);
    for (const blank of [null, undefined, ""]) {
      assert.equal(embed(blank).author?.name, heading);
      assert.doesNotMatch(JSON.stringify(embed(blank)), /uncategori[sz]ed|category/i);
    }
  }
});

test("Ask filters exact categories independently of item and note words", () => {
  const q: LedgerQuery = { ledger: "main", type: "any", category: "Gambling", text_any: [],
    people_all: [], payer: null, date_from: null, date_to: null, group_by: "none", sort: "newest", limit: 5 };
  const entry = (item: string, category: string | null, amount = 100): AskEntry => ({
    ...expense(category, amount, item), ledger: "main", date: "2026-01-02", currency: "CAD",
    totalMinor: amount, payers: [], shares: [],
  });
  const entries = [
    entry("Casino", "Gambling", 21999), entry("Gambling with friends", "Games & Hobbies", 650),
    { ...entry("T&T", "Groceries"), notes: "other snacks" }, entry("Phone", "Other"),
    entry("Sushi", null), { ...entry("Transfer", null), type: "settlement" as const },
  ];
  assert.deepEqual(queryLedger(entries, q).everyones_shares_together, ["$219.99"]);
  assert.deepEqual(queryLedger(entries, { ...q, category: "Other" }).entries.map(e => e.item), ["Phone"]);
  assert.deepEqual(queryLedger(entries, { ...q, category: "none" }).entries.map(e => e.item), ["Sushi"]);
  assert.equal(queryLedger(entries, { ...q, category: null, text_any: ["sushi"] }).matching_entries, 1);
  assert.equal(queryLedger(entries, { ...q, category: null, text_any: ["hobbies"] }).matching_entries, 0);
});

test("receipt notes and unassigned items survive an edit", () => {
  const items = [
    { description: "Fruit", quantity: 2, assignedUserIds: [1, 2], totalPrice: "12.00" },
    { description: "Monitor", quantity: 1, assignedUserIds: [], totalPrice: "305.00" },
  ];
  const note = "Office restock\nUse the summer discount";
  const s = formatReceiptNotes(items, [], 31700, 32800, note);
  assert.equal(receiptUserNotes(s), note);
  assert.deepEqual(parseReceiptNotes(s)?.map(i => i.assignedUserIds), [[1, 2], []]);
  assert.equal(parseReceiptNotes(s)?.[1].totalPrice, "305.00");
});

test("refunds stay signed, blank expenses count, and excluded amounts still move balances", () => {
  const s = summariseReview(yearPeriod(2026), [
    expense("Shopping", 10000), expense(null, 1000),
    { ...expense("Activities", -4600), sharesJson: [{ userId: 3, amountCents: -4600 }],
      lines: [{ userId: 1, amount: -4600 }, { userId: 3, amount: 4600 }] },
    expense("Paybacks", -1332), expense("Currency Exchange", 20000),
  ])!;
  assert.equal(s.expenseCount, 3);
  assert.equal(s.spentCents, 6400);
  assert.equal(s.uncategorisedCount, 1);
  assert.equal(s.notCounted.length, 2);
  assert.equal(s.balances.find(b => b.userId === 1)?.amountCents, 25068);
  assert.equal(s.spenders.at(-1)?.amountCents, -4600);
  assert.equal(s.categories.at(-1)?.amountCents, -4600);
  assert.equal(sum(s.spenders), s.spentCents);
  assert.deepEqual(stackScale(s.months, "amountCents"), { above: 11000, below: 4600, span: 15600 });
  assert.equal(s.comparison, null);
  const blank = summariseReview(monthPeriod("2026-03"), [expense(null, 100)])!;
  assert.deepEqual(blank.categories, [{ name: UNCATEGORISED, amountCents: 100, count: 1 }]);
  assert.equal(summariseReview(yearPeriod(2026), []), null);
  assert.equal(summariseReview(yearPeriod(2026), [expense("Paybacks", -100)])!.expenseCount, 0);
});

test("same-day venue aliases merge, unnamed meals stay out of restaurant rankings", () => {
  const data = ["Matsuyama dinner", "Matsuyama", "Birthday cake", "Ayce hotpot", "Matsuyama"].map(
    (name, i) => expense("Food & Restaurants", 1000, name, i === 4 ? "2026-03-02" : "2026-03-01"));
  const stats = summariseReview(yearPeriod(2026), data)!;
  assert.deepEqual(stats.restaurants, [{ name: "Matsuyama", amountCents: 3000, count: 2 }]);
  assert.equal(stats.spentCents, 5000);
});

test("annual comparison uses equal dates and complete labels, independent expense and dollar peaks", () => {
  const data = ["2025-01-31", "2025-11-12", "2026-01-02", "2026-02-01", "2026-02-09"].map(
    (date, id) => ({ id, date, category: "Shopping", item: "Shirt", amountCents: id === 2 ? 300 : 100, notes: null }));
  const r = categoryYear(data, 2026, "2026-03-20");
  assert.equal(r.comparison?.delta, 400);
  assert.equal(r.comparison?.driver.before.count, 1);
  assert.deepEqual(comparisonFigures(r.comparison!), { beforeAverage: 100, nowAverage: 167, share: "" });
  const peaks = monthPeaks(r.months);
  assert.equal(peaks.highest.key, "2026-01");
  assert.equal(peaks.busiest.key, "2026-02");
  assert.equal(categoryYear([...data, { ...data[1], category: null }], 2026, "2026-12-31").comparison, null);
});

test("monthly average labels show the divisor in years with gaps", () => {
  assert.deepEqual(monthlyAverage(445525, 12), { label: "Monthly average", cents: 37127 });
  assert.deepEqual(monthlyAverage(10001, 3), { label: "Avg. over 3 months", cents: 3334 });
  assert.deepEqual(monthlyAverage(-1200, 1), { label: "Avg. over 1 month", cents: -1200 });
  assert.equal(monthlyAverage(0, 0), null);
});

test("all spending categories, four awards and negative-only periods render legibly", () => {
  const rows = [...CATEGORIES.filter(countsAsSpending), null].map((name, i) =>
    expense(name, (i + 1) * 100, i ? "Test" : "Matsuyama"));
  const s = summariseReview(yearPeriod(2026), rows)!;
  assert.equal(s.awards.length, 4);
  assert.equal(s.categories.length, 9);
  for (const stats of [s, summariseReview(yearPeriod(2026), [expense("Activities", -400)])!]) {
    const cards = renderReviewSvgs(stats, { layout: "pages", chart: true, theme: "blue" });
    assert.ok(cards.every(svg => !/NaN|Infinity|height="-/.test(svg)));
    assert.equal(new Set(cards.map(svg => svg.match(/viewBox="[^"]+"/)?.[0])).size, 1);
  }
});

test("page delivery retries the failed page only and resumes at a permanent gap", async () => {
  const pages: number[] = [];
  const wait = async () => {};
  const delivery = await deliverReviewPages(4, 1, async page => {
    pages.push(page);
    if (page === 2 && pages.length === 2) return Response.json({ retry_after: 0.1 }, { status: 429 });
    return new Response(null, { status: page === 3 ? 403 : 204 });
  }, wait);
  assert.equal(delivery.posted, false);
  assert.equal(delivery.resumeAt, 3);
  const resumed = await deliverReviewPages(4, 3, async page => {
    pages.push(page);
    return new Response(null, { status: 204 });
  }, wait);
  assert.equal(resumed.posted, true);
  assert.deepEqual(pages, [1, 2, 2, 3, 3, 4]);
  const unknown = await deliverReviewPages(2, 1, async () => { throw Error("lost response"); }, wait);
  assert.deepEqual(unknown.pages.map(p => p.status), ["unknown", "skipped"]);
  const failed = await deliverReviewPages(1, 1, async () => new Response(null, { status: 503 }), wait);
  assert.equal(failed.pages[0].attempts, 3);
  let connect = 0;
  const recovered = await deliverReviewPages(1, 1, async () => {
    if (++connect === 1) throw new Error("connect", { cause: { code: "EAI_AGAIN" } });
    return new Response(null, { status: 204 });
  }, wait);
  assert.equal(recovered.pages[0].status, "posted");
  assert.equal(recovered.pages[0].attempts, 2);
});
