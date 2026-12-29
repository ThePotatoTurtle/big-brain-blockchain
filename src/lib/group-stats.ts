import { prisma } from "@/lib/db";
import { USERS } from "@/lib/users";
import { countsAsSpending } from "@/lib/categories";
import { categoryYear, placeKey, type CategoryYear, type SpendingEntry } from "@/lib/category-stats";
import { reportedExpense } from "@/lib/entry-split";
import { todayString } from "@/lib/utils";

/**
 * Numbers for the Stats page. Main ledger only, and "spent" follows the same
 * rule as the review cards (no currency exchange, paybacks or trip transfers).
 */

export interface PersonStats {
  userId: number;
  /** Paid up front, and what their own share came to. */
  frontedCents: number;
  shareCents: number;
  /** Expenses they were in on. */
  entries: number;
  /** Days in the period spent below zero, and the days counted. */
  daysInDebt: number;
  days: number;
}

export interface GroupStats {
  years: number[]; // newest first
  year: number | null; // null = all time
  spentCents: number;
  entries: number;
  biggest: { id: number; item: string; amountCents: number; date: string } | null;
  categoryReport: CategoryYear;
  estimatedSplits: number;
  /** Always every year, whatever period is chosen. [year][month 0-11] */
  calendar: { year: number; months: { spentCents: number; count: number }[] }[];
  people: PersonStats[];
  /** How many expenses each two people shared, most first. */
  pairs: { a: number; b: number; count: number }[];
  /** Things entered on more than one day; `count` is how many days. */
  places: { name: string; count: number; amountCents: number; lastDate: string }[];
  busiestDay: { date: string; count: number; amountCents: number } | null;
  /** The largest share one person had of a single entry. */
  biggestShare: { id: number; userId: number; item: string; amountCents: number } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (d: Date) => d.toISOString().split("T")[0];
const daysBetween = (from: string, to: string) =>
  Math.round((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS);

export async function getGroupStats(yearParam: number | null): Promise<GroupStats> {
  const today = todayString();
  const all = await prisma.transaction.findMany({
    where: { status: "confirmed", tripId: null, date: { lte: new Date(today) } },
    include: { lines: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  const years = [...new Set(all.map((t) => t.date.getUTCFullYear()))].sort((a, b) => b - a);
  const year = yearParam !== null && years.includes(yearParam) ? yearParam : null;
  const inPeriod = (date: string) => year === null || date.startsWith(`${year}-`);

  const calendar = new Map(
    years.map((y) => [y, Array.from({ length: 12 }, () => ({ spentCents: 0, count: 0 }))])
  );
  const people = new Map<number, PersonStats>(
    USERS.map((u) => [
      u.id,
      { userId: u.id, frontedCents: 0, shareCents: 0, entries: 0, daysInDebt: 0, days: 0 },
    ])
  );
  const pairs = new Map<string, { a: number; b: number; count: number }>();
  const places = new Map<string, GroupStats["places"][number]>();
  const days = new Map<string, { count: number; amountCents: number }>();
  let spentCents = 0;
  let entries = 0;
  const spending: SpendingEntry[] = [];
  let estimatedSplits = 0;
  let biggest: GroupStats["biggest"] = null;
  let biggestShare: GroupStats["biggestShare"] = null;

  for (const t of all) {
    if (t.type !== "expense" || t.transferJson || !countsAsSpending(t.category)) continue;
    const date = iso(t.date);
    const { payers, shares, total, estimated } = reportedExpense(t);
    spending.push({ id: t.id, date, category: t.category, amountCents: total, item: t.item, notes: t.notes });

    const cell = calendar.get(t.date.getUTCFullYear())![t.date.getUTCMonth()];
    cell.spentCents += total;
    cell.count++;
    if (!inPeriod(date)) continue;

    if (estimated) estimatedSplits++;
    spentCents += total;
    entries++;
    for (const p of payers) people.get(p.userId)!.frontedCents += p.amountCents;
    for (const s of shares) {
      const person = people.get(s.userId)!;
      person.shareCents += s.amountCents;
      person.entries++;
      if (s.amountCents > (biggestShare?.amountCents ?? 0)) {
        biggestShare = { id: t.id, userId: s.userId, item: t.item, amountCents: s.amountCents };
      }
    }
    const together = [...new Set(shares.map((s) => s.userId))].sort((a, b) => a - b);
    together.forEach((a, i) => {
      for (const b of together.slice(i + 1)) {
        const pair = pairs.get(`${a}-${b}`) ?? { a, b, count: 0 };
        pair.count++;
        pairs.set(`${a}-${b}`, pair);
      }
    });

    if (total <= 0) continue; // a rebate isn't an outing
    if (total > (biggest?.amountCents ?? 0)) {
      biggest = { id: t.id, item: t.item, amountCents: total, date };
    }
    const day = days.get(date) ?? { count: 0, amountCents: 0 };
    day.count++;
    day.amountCents += total;
    days.set(date, day);
    const key = placeKey(t.item);
    if (key) {
      const name = t.item.replace(/\s+(dinner|lunch|takeout|doordash)$/i, "").trim();
      const place = places.get(key) ?? { name, count: 0, amountCents: 0, lastDate: "" };
      // One night can take several entries; it's still one visit
      if (place.lastDate !== date) place.count++;
      place.amountCents += total;
      place.lastDate = date;
      places.set(key, place);
    }
  }

  // ---- days below zero: hold each balance until the next day it changes ----
  const lastDay = year !== null && `${year}-12-31` < today ? `${year}-12-31` : today;
  // Not before the ledger existed
  const began = all[0] ? iso(all[0].date) : today;
  const firstDay = year !== null && `${year}-01-01` > began ? `${year}-01-01` : began;
  const running = new Map<number, number>();
  const moveDates = [...new Set(all.map((t) => iso(t.date)))];
  let next = 0;
  const hold = (from: string, to: string) => {
    const start = from < firstDay ? firstDay : from;
    // The last day itself counts as well
    const end = to > lastDay ? iso(new Date(new Date(lastDay).getTime() + DAY_MS)) : to;
    const length = daysBetween(start, end);
    if (length <= 0) return;
    for (const person of people.values()) {
      person.days += length;
      if ((running.get(person.userId) ?? 0) < 0) person.daysInDebt += length;
    }
  };
  if (moveDates.length > 0) hold(firstDay, moveDates[0]);
  moveDates.forEach((date, i) => {
    while (next < all.length && iso(all[next].date) === date) {
      for (const l of all[next].lines) running.set(l.userId, (running.get(l.userId) ?? 0) + l.amount);
      next++;
    }
    hold(date, moveDates[i + 1] ?? "9999-12-31");
  });

  const busiest = [...days].sort(
    (a, b) => b[1].count - a[1].count || b[1].amountCents - a[1].amountCents
  )[0];

  return {
    years,
    year,
    categoryReport: categoryYear(spending, year ?? Number((spending.at(-1)?.date ?? today).slice(0, 4)), today),
    estimatedSplits,
    spentCents,
    entries,
    biggest,
    calendar: years.map((y) => ({ year: y, months: calendar.get(y)! })),
    people: [...people.values()],
    pairs: [...pairs.values()].sort((a, b) => b.count - a.count),
    places: [...places.values()]
      .filter((p) => p.count > 1)
      .sort((a, b) => b.count - a.count || b.amountCents - a.amountCents),
    busiestDay: busiest ? { date: busiest[0], ...busiest[1] } : null,
    biggestShare,
  };
}
