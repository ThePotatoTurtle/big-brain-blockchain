import { computeExpenseLines } from "./transactions";
import { dollarsToCents } from "./utils";
import type { TransactionWithDetails } from "./types";

/** A bill between two payers can still move money, e.g. paid 70/30 but split 50/50. */
export function changesBalances(
  payers: { userId: number; amount: string }[],
  shares: { userId: number; included: boolean; amount: string }[],
  total: number
) {
  return computeExpenseLines(
    payers.map((p) => ({ userId: p.userId, amountCents: payers.length > 1 ? dollarsToCents(p.amount) : total })),
    shares.filter((s) => s.included).map((s) => ({ userId: s.userId, amountCents: dollarsToCents(s.amount) }))
  ).length > 0;
}

/** A generated title must be regenerated if either person changes. */
export function settlementMethod(t: Pick<TransactionWithDetails, "lines" | "item">): string {
  const from = t.lines.find((line) => line.amount > 0);
  const to = t.lines.find((line) => line.amount < 0);
  return from && to && t.item === from.userName + " paid " + to.userName ? "Settlement" : t.item;
}

/**
 * Hand a half-filled entry to the New Entry form from anywhere on the site
 * (the "who's paying" panel, "Add again" on a past entry). It waits in
 * sessionStorage, so it survives the navigation to the home page. Nothing is
 * ever submitted: the person still checks it and presses the button.
 */
export interface EntryPrefill {
  type: "expense" | "settlement";
  item?: string;
  /** Shown above the form, so it's clear where the values came from. */
  hint?: string;
  // expense
  totalCents?: number;
  payers?: { userId: number; amountCents: number }[];
  /** Exact shares. Leave out and give `people` to have the total split evenly. */
  shares?: { userId: number; amountCents: number }[];
  people?: number[];
  // settlement
  fromUserId?: number;
  toUserId?: number;
  amountCents?: number;
}

const KEY = "bbb-entry-prefill";
export const PREFILL_EVENT = "bbb:entry-prefill";
export const ENTRY_FORM_ID = "new-entry";

export function requestPrefill(prefill: EntryPrefill): void {
  sessionStorage.setItem(KEY, JSON.stringify(prefill));
  // Picked up straight away if the form is on this page, on mount otherwise
  window.dispatchEvent(new Event(PREFILL_EVENT));
}

/** Read the waiting prefill, if any, and clear it. */
export function takePrefill(): EntryPrefill | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    return JSON.parse(raw) as EntryPrefill;
  } catch {
    return null;
  }
}
