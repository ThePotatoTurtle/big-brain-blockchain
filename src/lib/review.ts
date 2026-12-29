import { prisma } from "@/lib/db";
import { USERS } from "@/lib/users";
import { groupTimeZone, todayString } from "@/lib/utils";
import { countsAsSpending } from "@/lib/categories";
import { reportedExpense } from "@/lib/entry-split";
import { categoryRows, categorySummary, categoryYear, type SpendingEntry, type CategoryYear, type CategoryRow } from "@/lib/category-stats";
import { currentTransfers } from "@/lib/trip-categories";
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
  /** Expenses in the period, leaving out trip transfers and everything in `notCounted`. */
  spentCents: number;
  expenseCount: number;
  /** Entries in a category that isn't spending (currency exchange, paybacks). */
  notCounted: { name: string; amountCents: number; count: number }[];
  /** Counted expenses that nobody has put in a category yet. */
  uncategorisedCount: number;
  settlementCount: number;
  settledCents: number;
  biggest: { item: string; amountCents: number; payerIds: number[]; date: string } | null;
  /** What each person's shares added up to, biggest first. */
  spenders: Split;
  /** How much each person paid up front, biggest first. */
  payers: Split;
  restaurants: CategoryRow[];
  categories: CategoryRow[];
  months: CategoryYear["months"];
  awards: CategoryYear["awards"];
  comparison: CategoryYear["comparison"];
  yearToDate: CategoryRow[];
  estimatedSplits: number;
  inProgress: boolean;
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
    timeZone: groupTimeZone(now),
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

export { placeKey } from "@/lib/category-stats";

export interface ReviewOptions {
  /** Render a closed period in local previews without changing the clock. */
  asOf?: Date;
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
  return (await buildReviewBatch(period, false, options)).review;
}

/** December and the whole year close on the same day. Use one ledger read
 * so a last-minute edit cannot make the two sets of balances disagree. */
export async function buildReviewBatch(
  period: ReviewPeriod,
  includeDecember: boolean,
  options: ReviewOptions = {},
) {
  const today = todayString(options.asOf);
  const inProgress = iso(period.end) >= today;
  const through = inProgress ? new Date(today + "T00:00:00Z") : period.end;
  // Everything up to the period end: balances carry in from the first entry ever.
  const all = await prisma.transaction.findMany({
    where: { status: "confirmed", tripId: null, date: { lte: through } },
    include: { lines: true },
    orderBy: [{ date: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const transfers = await currentTransfers(all.filter(t => t.date >= period.start));
  const summary = (p: ReviewPeriod) => summariseReview(p, all, transfers, through, inProgress, options.categoryOverride);
  return {
    december: includeDecember && period.kind === "year" ? summary(monthPeriod(period.key + "-12")) : null,
    review: summary(period),
  };
}

type ReviewEntry = {
  id: number;
  date: Date;
  item: string;
  notes: string | null;
  type: "expense" | "settlement";
  category: string | null;
  totalAmountCents: number | null;
  payersJson: unknown;
  sharesJson: unknown;
  transferJson: unknown;
  lines: { userId: number; amount: number }[];
};

/** Sorted, confirmed main-ledger rows through the requested day. */
export function summariseReview(
  period: ReviewPeriod,
  all: ReviewEntry[],
  transfers: Map<string, TripTransferSummary> = new Map(),
  through = period.end,
  inProgress = false,
  categoryOverride?: Map<number, string>,
): ReviewStats | null {
  const inPeriod = all.filter(t => t.date >= period.start);
  if (!inPeriod.length) return null;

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
  let estimatedSplits = 0;
  let uncategorisedCount = 0;
  let biggest: ReviewStats["biggest"] = null;
  const spendByUser = new Map<number, number>();
  const paidByUser = new Map<number, number>();
  const changeByUser = new Map<number, number>();
  const spending: SpendingEntry[] = [];
  const leftOut = new Map<string, { amountCents: number; count: number }>();
  const trips: ReviewStats["trips"] = [];
  const add = (map: Map<number, number>, userId: number, cents: number) =>
    map.set(userId, (map.get(userId) ?? 0) + cents);

  const periodYear = period.start.getUTCFullYear();
  for (const t of all) {
    if (t.date < period.start) {
      // The comparison and quiet-month context use the same spending rules.
      if (t.date.getUTCFullYear() < periodYear - 1 || t.transferJson || t.type !== "expense") continue;
      const category = categoryOverride?.get(t.id) ?? t.category;
      if (countsAsSpending(category)) spending.push({
        id: t.id, date: iso(t.date), item: t.item, notes: t.notes, category, amountCents: reportedExpense(t).total,
      });
      continue;
    }
    for (const l of t.lines) add(changeByUser, l.userId, l.amount);

    if (t.transferJson) {
      const snapshot = t.transferJson as TripTransferSummary;
      const s = transfers.get(snapshot.tripSlug) ?? snapshot;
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

    const category = categoryOverride?.get(t.id) ?? t.category;
    const { total, estimated, payers, shares } = reportedExpense(t);
    if (category && !countsAsSpending(category)) {
      const out = leftOut.get(category) ?? { amountCents: 0, count: 0 };
      out.amountCents += Math.abs(total); // shared cashback is a negative entry
      out.count++;
      leftOut.set(category, out);
      continue;
    }

    expenseCount++;
    if (!category) uncategorisedCount++;
    if (estimated) estimatedSplits++;
    spentCents += total;

    spending.push({ id: t.id, date: iso(t.date), item: t.item, notes: t.notes, category, amountCents: total });
    for (const p of payers) add(paidByUser, p.userId, p.amountCents);
    for (const s of shares) add(spendByUser, s.userId, s.amountCents);

    if (total > 0 && (!biggest || total > biggest.amountCents)) {
      biggest = {
        item: t.item,
        amountCents: total,
        payerIds: payers.map((p) => p.userId),
        date: iso(t.date),
      };
    }
  }

  const sorted = (map: Map<number, number>): Split =>
    Array.from(map)
      .map(([userId, amountCents]) => ({ userId, amountCents }))
      .sort((a, b) => b.amountCents - a.amountCents);

  const year = period.kind === "year" ? categoryYear(spending, periodYear, iso(through)) : null;
  const { restaurants, categories, awards } = year ?? categorySummary(spending.filter(e => e.date >= iso(period.start)));

  return {
    period,
    lastEntryDate,
    spentCents,
    expenseCount,
    settlementCount,
    settledCents,
    notCounted: Array.from(leftOut).map(([name, v]) => ({ name, ...v })),
    uncategorisedCount,
    biggest,
    spenders: sorted(spendByUser),
    payers: sorted(paidByUser),
    restaurants,
    categories,
    awards,
    months: year?.months ?? [],
    comparison: year?.comparison ?? null,
    yearToDate: year ? year.categories : categoryRows(spending.filter(e => e.date.startsWith(periodYear + "-"))),
    estimatedSplits,
    inProgress,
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
      dates: [...chartDates, inProgress ? lastEntryDate : iso(period.end)],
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
