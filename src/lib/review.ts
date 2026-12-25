import { prisma } from "@/lib/db";
import { USERS } from "@/lib/users";
import { GROUP_TIME_ZONE } from "@/lib/utils";
import { UNCATEGORISED, countsAsSpending } from "@/lib/categories";
import type { TripTransferSummary } from "@/lib/types";

/**
 * The numbers behind the "month in review" and "year in review" Discord cards.
 * One calculation over any date range of the main ledger; the two cards are
 * just different layouts of the same result (see review-image.ts).
 */

type Split = { userId: number; amountCents: number }[];

export interface ReviewPeriod {
  kind: "month" | "year";
  /** "2026-11" or "2026" */
  key: string;
  /** "November 2026" or "2026" */
  label: string;
  /** First and last day, as UTC midnights (dates are stored date-only). */
  start: Date;
  end: Date;
}

export interface ReviewStats {
  period: ReviewPeriod;
  /** Date of the newest entry in the period, YYYY-MM-DD. */
  lastEntryDate: string;
  /** Expense totals for the period, leaving out currency exchange, rebates and trip transfers. */
  spentCents: number;
  expenseCount: number;
  settlementCount: number;
  settledCents: number;
  biggest: { item: string; amountCents: number; payerIds: number[]; date: string } | null;
  /** What each person's shares added up to, biggest first. */
  spenders: Split;
  /** How much each person paid up front, biggest first. */
  payers: Split;
  /** Places that show up more than once, most visits first. */
  places: { name: string; count: number; amountCents: number }[];
  /** Spending per calendar month. Filled for yearly periods only. */
  months: { key: string; label: string; spentCents: number; count: number }[];
  /** Spending per category, biggest first. */
  categories: { name: string; amountCents: number; count: number }[];
  /** False while no expense in the period has a category yet. */
  categorised: boolean;
  /** Net balance change over the period, non-zero only, biggest move first. */
  changes: Split;
  /** Balances at the end of the period, lowest first. */
  balances: Split;
  /** Lowest and highest balance each person hit during the period, widest range first. */
  swings: { userId: number; lowCents: number; highCents: number }[];
  /** Trips whose balances were moved into the main ledger during the period. */
  trips: {
    name: string;
    startDate: string;
    endDate: string;
    memberIds: number[];
    totals: { currency: string; amount: number }[];
    /** The trip's three biggest categories (CAD part only). */
    topCategories: { name: string; amountCents: number }[];
  }[];
  /** End-of-day balances for the chart. `dates` runs from `chartStart` to the period end. */
  chart: { dates: string[]; byUser: Record<number, number[]> };
}

const MONTHS_OF_CHART_FOR_A_MONTH = 6;

const iso = (d: Date) => d.toISOString().split("T")[0];

export function monthPeriod(month: string): ReviewPeriod {
  const [year, mon] = month.split("-").map(Number);
  const start = new Date(Date.UTC(year, mon - 1, 1));
  return {
    kind: "month",
    key: month,
    label: start.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
    start,
    end: new Date(Date.UTC(year, mon, 0)),
  };
}

export function yearPeriod(year: number): ReviewPeriod {
  return {
    kind: "year",
    key: String(year),
    label: String(year),
    start: new Date(Date.UTC(year, 0, 1)),
    end: new Date(Date.UTC(year, 11, 31)),
  };
}

function nowParts(now: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: GROUP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  return {
    year: Number(parts.find((p) => p.type === "year")?.value),
    month: Number(parts.find((p) => p.type === "month")?.value),
  };
}

/** "YYYY-MM" of the month before the current one, in the group's time zone. */
export function previousMonth(now = new Date()): string {
  const { year, month } = nowParts(now);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

/** The year before the current one, in the group's time zone. */
export function previousYear(now = new Date()): number {
  return nowParts(now).year - 1;
}

/** "Matsuyama Dinner" and "matsuyama" are the same place. */
export function placeKey(item: string): string {
  return item
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .replace(/\b(dinner|lunch|breakfast|takeout|doordash|online order|restaurant|bar)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ReviewOptions {
  /**
   * Category per transaction id, used instead of what is stored. Only for
   * previews (trying a labelling before it is written to the database).
   */
  categoryOverride?: Map<number, string>;
}

/**
 * Summarise one period of the main ledger. Returns null when nothing was
 * logged in it (the card is skipped rather than posted empty).
 */
export async function buildReview(
  period: ReviewPeriod,
  options: ReviewOptions = {}
): Promise<ReviewStats | null> {
  // Everything up to the period end: balances carry in from the first entry ever.
  const all = await prisma.transaction.findMany({
    where: { status: "confirmed", tripId: null, date: { lte: period.end } },
    include: { lines: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
  });
  const inPeriod = all.filter((t) => t.date >= period.start);
  if (inPeriod.length === 0) return null;

  const chartStart =
    period.kind === "year"
      ? period.start
      : new Date(
          Date.UTC(
            period.start.getUTCFullYear(),
            period.start.getUTCMonth() - (MONTHS_OF_CHART_FOR_A_MONTH - 1),
            1
          )
        );

  // ---- running balances: carried-in values, chart snapshots, swings ----
  const running = new Map<number, number>();
  const low = new Map<number, number>();
  const high = new Map<number, number>();
  const snapshots = new Map<string, Map<number, number>>();
  let chartCarry = new Map<number, number>();
  let periodCarry = new Map<number, number>();
  for (const t of all) {
    for (const l of t.lines) running.set(l.userId, (running.get(l.userId) ?? 0) + l.amount);
    if (t.date < chartStart) chartCarry = new Map(running);
    if (t.date < period.start) periodCarry = new Map(running);
    else {
      for (const u of USERS) {
        const v = running.get(u.id) ?? 0;
        low.set(u.id, Math.min(low.get(u.id) ?? periodCarry.get(u.id) ?? 0, v));
        high.set(u.id, Math.max(high.get(u.id) ?? periodCarry.get(u.id) ?? 0, v));
      }
    }
    if (t.date >= chartStart) snapshots.set(iso(t.date), new Map(running));
  }

  const snapshotDates = Array.from(snapshots.keys()).sort();
  const chartDates = [iso(chartStart), ...snapshotDates.filter((d) => d !== iso(chartStart))];
  const lastEntryDate = iso(inPeriod[inPeriod.length - 1].date);
  const byUser: Record<number, number[]> = {};
  for (const u of USERS) {
    let last = chartCarry.get(u.id) ?? 0;
    byUser[u.id] = chartDates.map((d) => {
      const snap = snapshots.get(d);
      if (snap) last = snap.get(u.id) ?? 0;
      return last;
    });
  }

  // ---- the period itself ----
  let spentCents = 0;
  let expenseCount = 0;
  let settlementCount = 0;
  let settledCents = 0;
  let categorised = false;
  let biggest: ReviewStats["biggest"] = null;
  const spendByUser = new Map<number, number>();
  const paidByUser = new Map<number, number>();
  const changeByUser = new Map<number, number>();
  const byCategory = new Map<string, { amountCents: number; count: number }>();
  const byPlace = new Map<string, { names: Map<string, number>; count: number; amountCents: number }>();
  const byMonth = new Map<string, { spentCents: number; count: number }>();
  const trips: ReviewStats["trips"] = [];
  const add = (map: Map<number, number>, userId: number, cents: number) =>
    map.set(userId, (map.get(userId) ?? 0) + cents);

  for (const t of inPeriod) {
    for (const l of t.lines) add(changeByUser, l.userId, l.amount);

    if (t.transferJson) {
      const s = t.transferJson as unknown as TripTransferSummary;
      trips.push({
        name: s.tripName,
        startDate: s.startDate,
        endDate: s.endDate,
        memberIds: s.memberIds,
        topCategories: Object.entries(s.categoryTotals?.CAD ?? {})
          .map(([name, amountCents]) => ({ name, amountCents: Number(amountCents) }))
          .sort((a, b) => b.amountCents - a.amountCents)
          .slice(0, 3),
        totals: Object.entries(s.currencyTotals ?? {})
          .map(([currency, amount]) => ({ currency, amount: Number(amount) }))
          .filter((x) => x.amount !== 0),
      });
      continue;
    }

    if (t.type === "settlement") {
      settlementCount++;
      settledCents += t.lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0);
      continue;
    }

    expenseCount++;
    const category = options.categoryOverride?.get(t.id) ?? t.category;
    if (category) categorised = true;
    if (!countsAsSpending(category)) continue;

    const total = t.totalAmountCents ?? 0;
    spentCents += total;

    const cat = byCategory.get(category ?? UNCATEGORISED) ?? { amountCents: 0, count: 0 };
    cat.amountCents += total;
    cat.count++;
    byCategory.set(category ?? UNCATEGORISED, cat);

    const monthKey = iso(t.date).slice(0, 7);
    const m = byMonth.get(monthKey) ?? { spentCents: 0, count: 0 };
    m.spentCents += total;
    m.count++;
    byMonth.set(monthKey, m);

    // Who paid, and who it was for. Older entries stored neither, so fall back
    // to the ledger lines: whoever is owed money paid, and whatever the others
    // don't owe is taken as the payers' own share.
    const creditors = t.lines.filter((l) => l.amount > 0);
    const storedPayers = t.payersJson as Split | null;
    const storedShares = t.sharesJson as Split | null;
    const payers: Split =
      storedPayers ??
      (creditors.length === 1
        ? [{ userId: creditors[0].userId, amountCents: total }]
        : creditors.map((l) => ({ userId: l.userId, amountCents: l.amount })));
    for (const p of payers) add(paidByUser, p.userId, p.amountCents);
    if (storedShares) {
      for (const s of storedShares) add(spendByUser, s.userId, s.amountCents);
    } else {
      let owedByOthers = 0;
      for (const l of t.lines.filter((l) => l.amount < 0)) {
        add(spendByUser, l.userId, -l.amount);
        owedByOthers += -l.amount;
      }
      const rest = total - owedByOthers;
      if (rest > 0 && creditors.length > 0) {
        for (const l of creditors) add(spendByUser, l.userId, Math.round(rest / creditors.length));
      }
    }

    if (total > 0 && (!biggest || total > biggest.amountCents)) {
      biggest = {
        item: t.item,
        amountCents: total,
        payerIds: payers.map((p) => p.userId),
        date: iso(t.date),
      };
    }

    // Until entries have categories every expense is a candidate "place";
    // afterwards only food counts, so "Gas" never tops the list.
    const key = placeKey(t.item);
    if (key && (!category || category === "Food & Restaurants")) {
      const place = byPlace.get(key) ?? { names: new Map(), count: 0, amountCents: 0 };
      place.count++;
      place.amountCents += total;
      const display = t.item.replace(/\s+(dinner|lunch|takeout|doordash)$/i, "").trim();
      place.names.set(display, (place.names.get(display) ?? 0) + 1);
      byPlace.set(key, place);
    }
  }

  const sorted = (map: Map<number, number>): Split =>
    Array.from(map)
      .filter(([, amountCents]) => amountCents > 0)
      .map(([userId, amountCents]) => ({ userId, amountCents }))
      .sort((a, b) => b.amountCents - a.amountCents);

  const months: ReviewStats["months"] = [];
  if (period.kind === "year") {
    for (let i = 0; i < 12; i++) {
      const d = new Date(Date.UTC(period.start.getUTCFullYear(), i, 1));
      const key = d.toISOString().slice(0, 7);
      months.push({
        key,
        label: d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }),
        spentCents: byMonth.get(key)?.spentCents ?? 0,
        count: byMonth.get(key)?.count ?? 0,
      });
    }
  }

  return {
    period,
    lastEntryDate,
    spentCents,
    expenseCount,
    settlementCount,
    settledCents,
    biggest,
    spenders: sorted(spendByUser),
    payers: sorted(paidByUser),
    places: Array.from(byPlace.values())
      .filter((p) => p.count > 1)
      .map((p) => ({
        name: Array.from(p.names).sort((a, b) => b[1] - a[1])[0][0],
        count: p.count,
        amountCents: p.amountCents,
      }))
      .sort((a, b) => b.count - a.count || b.amountCents - a.amountCents),
    months,
    categories: Array.from(byCategory)
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.amountCents - a.amountCents),
    categorised,
    changes: Array.from(changeByUser)
      .filter(([, amountCents]) => amountCents !== 0)
      .map(([userId, amountCents]) => ({ userId, amountCents }))
      .sort((a, b) => Math.abs(b.amountCents) - Math.abs(a.amountCents)),
    balances: USERS.map((u) => ({ userId: u.id, amountCents: running.get(u.id) ?? 0 })).sort(
      (a, b) => a.amountCents - b.amountCents
    ),
    swings: USERS.map((u) => ({
      userId: u.id,
      lowCents: low.get(u.id) ?? 0,
      highCents: high.get(u.id) ?? 0,
    }))
      .filter((s) => s.highCents !== s.lowCents)
      .sort((a, b) => b.highCents - b.lowCents - (a.highCents - a.lowCents)),
    trips,
    // A period still in progress stops at its newest entry, not at a future date
    chart: {
      dates: [...chartDates, period.end.getTime() > Date.now() ? lastEntryDate : iso(period.end)],
      byUser: appendLast(byUser),
    },
  };
}

/** Hold each final balance out to the period end so chart lines reach the right edge. */
function appendLast(byUser: Record<number, number[]>): Record<number, number[]> {
  const out: Record<number, number[]> = {};
  for (const [id, values] of Object.entries(byUser)) {
    out[Number(id)] = [...values, values[values.length - 1]];
  }
  return out;
}
