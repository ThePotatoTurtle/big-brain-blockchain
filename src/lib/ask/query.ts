import { USERS, getUserById } from "@/lib/users";
import { placeKey } from "@/lib/category-stats";
import { countsAsSpending } from "@/lib/categories";
import type { Split } from "@/lib/entry-split";

/**
 * The sums behind "Ask the ledger". Claude picks the filters; everything is
 * added up here, in integer minor units, so an answer is never model
 * arithmetic. Pure functions over a list of entries: nothing here can write.
 */

export interface AskEntry {
  id: number;
  date: string; // YYYY-MM-DD
  type: "expense" | "settlement";
  item: string;
  notes: string | null;
  category: string | null;
  /** "main" or a trip slug. */
  ledger: string;
  currency: string;
  totalMinor: number;
  estimatedSplit?: boolean;
  payers: Split; // settlements: who sent the money
  shares: Split; // settlements: who received it
  lines: { userId: number; amount: number }[]; // effect on balances
}

export type GroupBy = "none" | "item" | "month" | "year" | "weekday" | "category" | "ledger";

export interface LedgerQuery {
  ledger: string; // "main", "all" or a trip slug
  type: "expense" | "settlement" | "any";
  category: string | null; // exact label, "none" for unlabelled expenses
  text_any: string[];
  people_all: string[];
  payer: string | null;
  date_from: string | null;
  date_to: string | null;
  group_by: GroupBy;
  sort: "newest" | "oldest" | "largest";
  limit: number;
}

const nameOf = (id: number) => getUserById(id)?.name ?? "?";
const idOf = (name: string) => USERS.find((u) => u.name.toLowerCase() === name.toLowerCase())?.id;

/** Written the way the answer should show it: "$12.50", "¥1,250", "12.50 USD". */
export function asMoney(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  if (currency === "JPY") return `${sign}¥${abs.toLocaleString("en-US")}`;
  const amount = (abs / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return currency === "CAD" ? `${sign}$${amount}` : `${sign}${amount} ${currency}`;
}

/** Totals kept apart per currency: dollars and yen are never added together. */
class Totals {
  private byCurrency = new Map<string, number>();
  add(minor: number, currency: string) {
    this.byCurrency.set(currency, (this.byCurrency.get(currency) ?? 0) + minor);
  }
  get size() {
    return this.byCurrency.size ? Math.max(...this.byCurrency.values()) : 0;
  }
  toJSON() {
    return [...this.byCurrency].map(([currency, minor]) => asMoney(minor, currency));
  }
}

function matches(e: AskEntry, q: LedgerQuery): boolean {
  if (q.ledger !== "all" && e.ledger !== q.ledger) return false;
  if (q.type !== "any" && e.type !== q.type) return false;
  if (q.category != null && (e.type !== "expense" || (e.category ?? "none") !== q.category)) return false;
  if (q.date_from && e.date < q.date_from) return false;
  if (q.date_to && e.date > q.date_to) return false;
  if (q.text_any.length > 0) {
    const text = `${e.item}\n${e.notes ?? ""}`.toLowerCase();
    if (!q.text_any.some((t) => text.includes(t.toLowerCase()))) return false;
  }
  if (q.payer && !e.payers.some((p) => p.userId === idOf(q.payer!))) return false;
  // Being "in on" an expense means having a share of it; a settlement involves both ends
  const involved = e.type === "settlement" ? [...e.payers, ...e.shares] : e.shares;
  return q.people_all.every((name) => involved.some((s) => s.userId === idOf(name)));
}

/** Groups listed at most; `total_groups` says how many there were. */
const MAX_GROUPS = 60;

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function groupKey(e: AskEntry, by: GroupBy): string {
  switch (by) {
    case "item":
      // "Matsuyama dinner" and "matsuyama" are one place
      return placeKey(e.item) || e.item.trim().toLowerCase();
    case "month":
      return e.date.slice(0, 7);
    case "year":
      return e.date.slice(0, 4);
    case "weekday":
      return WEEKDAYS[new Date(`${e.date}T00:00:00Z`).getUTCDay()];
    case "category":
      return e.category ?? "no category";
    default:
      return e.ledger;
  }
}

export function queryLedger(entries: AskEntry[], q: LedgerQuery) {
  const found = entries.filter((e) => matches(e, q));
  const total = new Totals();
  const paid = new Map<number, Totals>();
  const share = new Map<number, Totals>();
  const counts = new Map<number, number>();
  // Buying yen or sharing out cashback isn't spending, here as everywhere else
  const notSpending = new Totals();
  const excludedShares = new Map<number, Totals>();
  let notSpendingCount = 0;
  const settlements = new Totals();
  let settlementCount = 0;
  const inTotals = (e: AskEntry) =>
    e.type === "settlement" ? q.type === "settlement" : countsAsSpending(e.category);
  const asked = new Set<number | undefined>(q.people_all.map(idOf));
  const groups = new Map<
    string,
    { count: number; days: Set<string>; total: Totals; shares: Map<number, Totals>; last: string }
  >();
  const bump = (map: Map<number, Totals>, id: number, minor: number, currency: string) => {
    if (!map.has(id)) map.set(id, new Totals());
    map.get(id)!.add(minor, currency);
  };

  for (const e of found) {
    if (e.type === "settlement" && q.type === "any") {
      settlements.add(e.totalMinor, e.currency);
      settlementCount++;
      continue;
    }
    if (!inTotals(e)) {
      notSpending.add(e.totalMinor, e.currency);
      for (const s of e.shares) bump(excludedShares, s.userId, s.amountCents, e.currency);
      notSpendingCount++;
      continue;
    }
    total.add(e.totalMinor, e.currency);
    for (const p of e.payers) bump(paid, p.userId, p.amountCents, e.currency);
    for (const s of e.shares) {
      bump(share, s.userId, s.amountCents, e.currency);
      counts.set(s.userId, (counts.get(s.userId) ?? 0) + 1);
    }
    if (q.group_by !== "none") {
      const key = groupKey(e, q.group_by);
      const g = groups.get(key) ?? { count: 0, days: new Set(), total: new Totals(), shares: new Map(), last: e.date };
      g.count++;
      g.days.add(e.date);
      for (const s of e.shares) if (asked.has(s.userId) && e.type === "expense") bump(g.shares, s.userId, s.amountCents, e.currency);
      g.total.add(e.totalMinor, e.currency);
      if (e.date > g.last) g.last = e.date;
      groups.set(key, g);
    }
  }

  const limit = Math.min(Math.max(Math.trunc(q.limit) || 0, 0), 40);
  // "Largest" for someone means their own part, not the size of the bill
  const weight = (e: AskEntry) =>
    asked.size > 0 && e.type === "expense"
      ? e.shares.reduce((sum, s) => sum + (asked.has(s.userId) ? s.amountCents : 0), 0)
      : e.totalMinor;
  const groupWeight = (g: { total: Totals; shares: Map<number, Totals> }) =>
    g.shares.size > 0 ? [...g.shares.values()].reduce((sum, t) => sum + t.size, 0) : g.total.size;
  const sorted = [...found].sort((a, b) =>
    q.sort === "largest"
      ? Number(inTotals(b)) - Number(inTotals(a)) || weight(b) - weight(a)
      : q.sort === "oldest"
        ? a.date.localeCompare(b.date) || a.id - b.id
        : b.date.localeCompare(a.date) || b.id - a.id
  );

  return {
    matching_entries: found.length,
    ...(found.some((e) => e.estimatedSplit)
      ? { estimated_splits: "Some personal amounts were reconstructed from net ledger lines." } : {}),
    // First and spelled out: a plain "total" gets taken for one person's spending
    ...(asked.size > 0 && q.type !== "settlement"
      ? { own_share: Object.fromEntries(q.people_all.map((name) => [name, share.get(idOf(name)!)?.toJSON() ?? []])) }
      : {}),
    everyones_shares_together: total.toJSON(),
    ...(notSpendingCount > 0
      ? { left_out_of_totals: {
          what: q.category ?? "currency exchange and paybacks",
          entries: notSpendingCount,
          total: notSpending.toJSON(),
          own_share: Object.fromEntries([...excludedShares].map(([id, t]) => [nameOf(id), t.toJSON()])),
        } }
      : {}),
    ...(settlementCount > 0 ? { settlements_only: { entries: settlementCount, total: settlements.toJSON() } } : {}),
    first_date: found.reduce<string | null>((d, e) => (!d || e.date < d ? e.date : d), null),
    last_date: found.reduce<string | null>((d, e) => (!d || e.date > d ? e.date : d), null),
    per_person: USERS.filter((u) => paid.has(u.id) || share.has(u.id)).map((u) => ({
      name: u.name,
      entries_in_on: counts.get(u.id) ?? 0,
      paid_up_front: paid.get(u.id)?.toJSON() ?? [],
      own_share: share.get(u.id)?.toJSON() ?? [],
    })),
    ...(groups.size > 0
      ? {
          total_groups: groups.size,
          groups: [...groups]
            .map(([key, g]) => ({ key, ...g }))
            .sort((a, b) =>
              q.sort === "largest"
                ? groupWeight(b) - groupWeight(a)
                : b.days.size - a.days.size || b.count - a.count || b.total.size - a.total.size
            )
            .slice(0, MAX_GROUPS)
            .map((g) => ({
              [q.group_by]: g.key,
              different_days: g.days.size,
              entries: g.count,
              ...(g.shares.size > 0
                ? { own_share: Object.fromEntries([...g.shares].map(([id, t]) => [nameOf(id), t.toJSON()])) }
                : {}),
              everyones_shares_together: g.total.toJSON(),
              last_date: g.last,
            })),
        }
      : {}),
    entries: sorted.slice(0, limit).map((e) => ({
      id: e.id,
      date: e.date,
      type: e.type,
      item: e.item,
      total: asMoney(e.totalMinor, e.currency),
      ledger: e.ledger,
      ...(e.category ? { category: e.category } : {}),
      ...(e.type === "expense" && !countsAsSpending(e.category) ? { not_spending: e.category } : {}),
      [e.type === "settlement" ? "sent_by" : "paid_by"]: e.payers.map((p) => nameOf(p.userId)),
      [e.type === "settlement" ? "received_by" : "shares"]: e.shares.map(
        (s) => `${nameOf(s.userId)} ${asMoney(s.amountCents, e.currency)}`
      ),
      ...(e.notes ? { notes: e.notes.slice(0, 200) } : {}),
    })),
  };
}

/**
 * Everyone's main-ledger balance at the end of a day (today when null).
 * Trip-close transfers move balances without being spending, so they come in
 * separately as `transfers`.
 */
export function balancesOn(
  entries: AskEntry[],
  transfers: { date: string; lines: AskEntry["lines"] }[],
  date: string | null
) {
  const net = new Map<number, number>();
  for (const e of [...entries.filter((e) => e.ledger === "main"), ...transfers]) {
    if (date && e.date > date) continue;
    for (const l of e.lines) net.set(l.userId, (net.get(l.userId) ?? 0) + l.amount);
  }
  return USERS.map((u) => ({ name: u.name, balance: asMoney(net.get(u.id) ?? 0, "CAD") }));
}
