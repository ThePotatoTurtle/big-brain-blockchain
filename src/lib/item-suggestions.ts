import { prisma } from "@/lib/db";
import { resolveSplit, type Split } from "@/lib/entry-split";

/** An item name used before, with who was in on it the last time. */
export interface ItemSuggestion {
  name: string;
  /** Different days it was entered on: one night can take several entries. */
  count: number;
  lastDate: string; // YYYY-MM-DD
  people: number[];
}

/** Every item name on the main ledger, most used first, then most recent. */
export async function getItemSuggestions(): Promise<ItemSuggestion[]> {
  const entries = await prisma.transaction.findMany({
    where: { type: "expense", tripId: null, status: "confirmed" },
    select: {
      item: true,
      date: true,
      totalAmountCents: true,
      payersJson: true,
      sharesJson: true,
      transferJson: true,
      lines: { select: { userId: true, amount: true } },
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });

  const byName = new Map<string, ItemSuggestion>();
  const days = new Map<string, Set<string>>();
  for (const e of entries) {
    // Trip transfers and rebates aren't something anyone types in again
    if (e.transferJson || (e.totalAmountCents ?? 0) <= 0) continue;
    const name = e.item.trim();
    const key = name.toLowerCase();
    const date = e.date.toISOString().split("T")[0];
    days.set(key, (days.get(key) ?? new Set()).add(date));
    const seen = byName.get(key);
    // The newest entry decides who was there, unless it was only one person
    if (seen && seen.people.length > 1) continue;
    const { shares } = resolveSplit({
      totalAmountCents: e.totalAmountCents,
      payers: e.payersJson as Split | null,
      shares: e.sharesJson as Split | null,
      lines: e.lines,
    });
    const people = shares.map((s) => s.userId).sort((a, b) => a - b);
    if (!seen) byName.set(key, { name, count: 0, lastDate: date, people });
    else if (people.length > 1) seen.people = people;
  }
  for (const [key, s] of byName) s.count = days.get(key)!.size;
  return [...byName.values()].sort(
    (a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate)
  );
}
