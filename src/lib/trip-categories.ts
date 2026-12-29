import { prisma } from "@/lib/db";
import type { TripTransferSummary } from "@/lib/types";
import type { Split } from "@/lib/entry-split";

/** Closed trips may be re-labelled. Refresh just the category breakdown for
 * display, preserving the original transfer, currency and member balances. */
export async function currentTransfers(rows: { transferJson: unknown }[]) {
  const summaries = new Map<string, TripTransferSummary>();
  for (const row of rows) {
    const summary = row.transferJson as TripTransferSummary | null;
    if (summary) summaries.set(summary.tripSlug, summary);
  }
  if (!summaries.size) return summaries;
  const expenses = await prisma.transaction.findMany({
    where: { tripId: { in: [...summaries.keys()] }, type: "expense", status: "confirmed", conversionBatchId: null },
    select: { tripId: true, category: true, currency: true, sharesJson: true },
  });
  const byTrip = new Map<string, TripTransferSummary["categoryTotals"]>();
  for (const t of expenses) {
    const shares = t.sharesJson as Split | null;
    if (!t.tripId || !shares?.length) continue;
    const totals: TripTransferSummary["categoryTotals"] = byTrip.get(t.tripId) ?? {};
    const byCategory = totals[t.currency] ??= {};
    const key = t.category ?? "Others";
    byCategory[key] = (byCategory[key] ?? 0) + shares.reduce((n, s) => n + s.amountCents, 0);
    byTrip.set(t.tripId, totals);
  }
  for (const [slug, totals] of byTrip) {
    const snapshot = summaries.get(slug)!;
    const categoryTotals = { ...snapshot.categoryTotals };
    for (const [currency, cats] of Object.entries(totals)) {
      // Fall back to the snapshot for archived or incomplete trip data.
      if (Object.values(cats).reduce((a, b) => a + b, 0) === snapshot.currencyTotals[currency]) {
        categoryTotals[currency] = cats;
      }
    }
    summaries.set(slug, { ...snapshot, categoryTotals });
  }
  return summaries;
}
