import { UNCATEGORISED } from "./categories";

export interface SpendingEntry {
  id: number;
  date: string;
  item: string;
  notes: string | null;
  category: string | null;
  amountCents: number;
}

export interface CategoryRow {
  name: string;
  count: number;
  amountCents: number;
}

export interface CategoryAward {
  title: string;
  category: string;
  item: string;
  amountCents: number;
  id?: number;
}

export interface CategoryMonth {
  key: string;
  label: string;
  spentCents: number;
  count: number;
  categories: CategoryRow[];
}

// Stable across the monthly report, yearly pages and the interactive chart.
const COLOURS = new Map([
  ["Food & Restaurants", "#609BFF"], ["Groceries", "#FBBF44"],
  ["Shopping", "#37D4B5"], ["Games & Hobbies", "#BB97FF"],
  ["Activities", "#A3D65C"], ["Gambling", "#FC8299"],
  ["Transport", "#A8BCCF"], ["Other", "#FB9B53"],
  [UNCATEGORISED, "#E4E8F0"],
]);

export const categoryColour = (name: string) => COLOURS.get(name) ?? "#C1CAD8";

export function placeKey(item: string): string {
  return item.toLowerCase()
    .replace(/[^\p{L}\p{N}& ]+/gu, " ")
    .replace(/\b(dinner|lunch|breakfast|takeout|doordash|online order|restaurant|bar)\b/g, " ")
    .replace(/\s+/g, " ").trim();
}

// Only named venues qualify. Generic meals, e.g. AYCE hotpot, still count
// towards food spending. A note line "Venue: Something" works for a new place.
const venues = [
  "AYA Beef Noodle House", "Afghan Chopan", "Afuri", "Banh Mi Tres Bon", "Bubble Waffle",
  "Daan Korean", "Dynasty", "Dynasty Dumpling House", "Edo", "Fish With You",
  "Gami Sushi", "Gang Nam KBBQ", "Green Basil Thai", "Gyubee", "HK BBQ Master",
  "Hanpan Korea", "Happy Lamb Hot Pot", "Hibiki Ramen Yakitori", "IHOP", "Italian Tomato",
  "Kokoro Tokyo Mazesoba", "Keelung Taiwanese", "Kokoro Ramen", "Lemongrass Kingsway",
  "Mama Fan", "Matsuyama", "McDonald's", "Memory Corner", "Micha", "Motonobu Udon",
  "Mrbro", "Myth Szechuan", "Nam Han San Sung Korean", "Nordel Sushi", "Pal Pal Noodle House",
  "Pearl Castle", "Pho 68", "Popeye", "Red Bud", "Royal Seoul House", "Samsoonie",
  "Samsoonie Noodle And Rice", "Sanpoutei Ramen", "Santouka Ramen", "Seoul Grill House",
  "Silver Tower", "Sushi California", "Sushi Lovers", "Szechuan Delicious", "Talay Thai",
  "Tang Vietnamese", "Thai Away", "Thai Son", "The Great Indian Crusine", "The Mexican",
  "Three Woks", "Yuu Japanese Tapas",
];
const aliases = new Map(venues.map(name => [placeKey(name), name]));
aliases.set("mcd", "McDonald's");
aliases.set("nam han san sung korea", "Nam Han San Sung Korean");

function topRestaurants(entries: SpendingEntry[]): CategoryRow[] {
  const places = new Map<string, { name: string; days: Set<string>; amountCents: number }>();
  for (const e of entries) {
    if (e.category !== "Food & Restaurants") continue;
    const named = e.notes?.match(/^venue:[ \t]*(.+)$/im)?.[1].trim();
    const name = aliases.get(placeKey(named || e.item)) ?? named;
    if (!name) continue;
    const key = placeKey(name);
    const p = places.get(key) ?? { name, days: new Set<string>(), amountCents: 0 };
    if (e.amountCents > 0) p.days.add(e.date);
    p.amountCents += e.amountCents;
    places.set(key, p);
  }
  return [...places.values()].filter(p => p.days.size > 0)
    .map(p => ({ name: p.name, count: p.days.size, amountCents: p.amountCents }))
    .sort((a, b) => b.count - a.count || b.amountCents - a.amountCents || a.name.localeCompare(b.name));
}

export function categoryRows(entries: SpendingEntry[]): CategoryRow[] {
  const totals = new Map<string, CategoryRow>();
  for (const t of entries) {
    const name = t.category || UNCATEGORISED;
    const row = totals.get(name) ?? { name, count: 0, amountCents: 0 };
    row.count++;
    row.amountCents += t.amountCents;
    totals.set(name, row);
  }
  return [...totals.values()].sort((a, b) => b.amountCents - a.amountCents || a.name.localeCompare(b.name));
}

export function categorySummary(entries: SpendingEntry[]) {
  const categories = categoryRows(entries);
  const restaurants = topRestaurants(entries);
  const awards: CategoryAward[] = [];
  const favourite = restaurants[0];
  if (favourite) awards.push({
    title: "Favourite restaurant", category: "Food & Restaurants",
    item: `${favourite.name} · ${favourite.count} ${favourite.count === 1 ? "visit" : "visits"}`,
    amountCents: favourite.amountCents,
  });
  for (const [category, title] of [["Games & Hobbies", "Biggest hobby purchase"], ["Shopping", "Biggest shopping spree"]]) {
    const win = entries.filter(t => t.category === category && t.amountCents > 0)
      .sort((a, b) => b.amountCents - a.amountCents || a.id - b.id)[0];
    if (win) awards.push({ title, category, item: win.item, amountCents: win.amountCents, id: win.id });
  }
  const gambling = categories.find(c => c.name === "Gambling");
  if (gambling) awards.push({
    title: "Gambling fund", category: gambling.name, amountCents: gambling.amountCents,
    item: gambling.count === 1 ? "1 entry" : `${gambling.count} entries`,
  });
  return { categories, restaurants, awards };
}

const sum = (rows: CategoryRow[]) => rows.reduce((a, r) => a + r.amountCents, 0);

/** Compare only periods with complete categories. Use the same calendar
 * cutoff for this year and last when the current year is still in progress. */
export function compareYears(current: CategoryRow[], previous: CategoryRow[]) {
  if (!current.length || !previous.length || [...current, ...previous].some(r => r.name === UNCATEGORISED)) return null;
  const delta = sum(current) - sum(previous);
  const names = new Set([...current, ...previous].map(r => r.name));
  const changes = [...names].map(name => {
    const empty = { name, amountCents: 0, count: 0 };
    const now = current.find(c => c.name === name) ?? empty;
    const before = previous.find(c => c.name === name) ?? empty;
    return { name, now, before, change: now.amountCents - before.amountCents };
  });
  const driver = changes.sort((a, b) => delta === 0
    ? Math.abs(b.change) - Math.abs(a.change) : Math.sign(delta) * (b.change - a.change))[0];
  return { delta, driver, priorCents: sum(previous) };
}

export function categoryYear(entries: SpendingEntry[], year: number, through: string) {
  const cutoff = through.startsWith(String(year)) ? through.slice(5) : "12-31";
  const forYear = (y: number) => entries.filter(t => t.date.startsWith(y + "-") && t.date.slice(5) <= cutoff);
  const current = forYear(year);
  const summary = categorySummary(current);
  const months: CategoryMonth[] = Array.from({ length: 12 }, (_, i) => {
    const key = year + "-" + String(i + 1).padStart(2, "0");
    const rows = current.filter(e => e.date.startsWith(key));
    const categories = categoryRows(rows);
    return { key, label: MONTHS[i].slice(0, 3), count: rows.length, spentCents: sum(categories), categories };
  });
  return {
    ...summary, year, months, cutoff,
    comparison: compareYears(summary.categories, categoryRows(forYear(year - 1))),
  };
}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export type CategoryYear = ReturnType<typeof categoryYear>;

/** Dollar and entry-count peaks can be different. Empty months never win. */
export function monthPeaks(months: CategoryMonth[]) {
  const active = months.filter(m => m.count > 0);
  return {
    highest: [...active].sort((a, b) => b.spentCents - a.spentCents)[0],
    busiest: [...active].sort((a, b) => b.count - a.count)[0],
    quietest: [...active].sort((a, b) => a.spentCents - b.spentCents)[0],
    active: active.length,
  };
}

/** Keep the denominator visible in years with gaps. */
export function monthlyAverage(spentCents: number, monthsWithExpenses: number) {
  if (!monthsWithExpenses) return null;
  return {
    label: monthsWithExpenses === 12 ? "Monthly average"
      : `Avg. over ${monthsWithExpenses} ${monthsWithExpenses === 1 ? "month" : "months"}`,
    cents: Math.round(spentCents / monthsWithExpenses),
  };
}

export function comparisonFigures(comparison: NonNullable<CategoryYear["comparison"]>) {
  const { driver, delta } = comparison;
  const { now, before, change } = driver;
  const share = delta && change / delta > 0 && change / delta < 1
    ? `${Math.round(100 * change / delta)}% of ${delta > 0 ? "increase" : "decrease"}` : "";
  const average = (row: CategoryRow) => row.count ? Math.round(row.amountCents / row.count) : null;
  return { share, beforeAverage: average(before), nowAverage: average(now) };
}

/** Positive and negative stacks share one baseline so refunds remain visible. */
export function stackScale(months: CategoryMonth[], metric: "amountCents" | "count") {
  const sums = months.map(m => m.categories.reduce(([pos, neg], row) =>
    [pos + Math.max(0, row[metric]), neg + Math.max(0, -row[metric])], [0, 0]));
  const above = Math.max(...sums.map(([p]) => p), 0);
  const below = Math.max(...sums.map(([, n]) => n), 0);
  return { above, below, span: above + below || 1 };
}
