/**
 * Categories for main-ledger expenses. Trips keep their own lists in
 * `src/lib/trips/`. Edit this list directly; nothing else needs to change.
 */
export const CATEGORIES = [
  "Food & Restaurants",
  "Groceries & Supplies",
  "Activities",
  "Transport",
  "Shopping",
  "Games & Subscriptions",
  "Gambling",
  "Currency Exchange",
  "Rebates & Adjustments",
  "Other",
] as const;

export type Category = (typeof CATEGORIES)[number];

/** Shown for expenses nobody has put in a category yet. */
export const UNCATEGORISED = "Uncategorised";

/**
 * Categories that move money around without anything being bought. They are
 * left out of every "spent" figure: buying yen isn't spending, and a cashback
 * rebate is one person handing money back.
 */
const NOT_SPENDING: readonly string[] = ["Currency Exchange", "Rebates & Adjustments"];

export function countsAsSpending(category: string | null | undefined): boolean {
  return !category || !NOT_SPENDING.includes(category);
}
