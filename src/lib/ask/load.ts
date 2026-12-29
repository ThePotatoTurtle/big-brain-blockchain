import { prisma } from "@/lib/db";
import { reportedExpense } from "@/lib/entry-split";
import type { AskEntry } from "@/lib/ask/query";

/** The whole ledger in the shape "Ask the ledger" searches. Read only. */
export async function loadAskEntries(): Promise<{
  entries: AskEntry[];
  transfers: { date: string; lines: AskEntry["lines"] }[];
}> {
  const rows = await prisma.transaction.findMany({
    where: { status: "confirmed" },
    include: { lines: { select: { userId: true, amount: true } } },
    orderBy: { id: "asc" },
  });

  const entries: AskEntry[] = [];
  const transfers: { date: string; lines: AskEntry["lines"] }[] = [];
  for (const t of rows) {
    const date = t.date.toISOString().split("T")[0];
    if (t.transferJson) {
      // Closing a trip writes two of these: one on the main ledger, and its
      // mirror image on the trip, which would cancel it out here
      if (!t.tripId) transfers.push({ date, lines: t.lines });
      continue;
    }
    // Currency conversions are bookkeeping
    if (t.conversionBatchId) continue;

    const { payers, shares, total, estimated } =
      t.type === "settlement"
        ? {
            total: t.totalAmountCents ?? 0,
            estimated: false,
            payers: t.lines.filter((l) => l.amount > 0).map((l) => ({ userId: l.userId, amountCents: l.amount })),
            shares: t.lines.filter((l) => l.amount < 0).map((l) => ({ userId: l.userId, amountCents: -l.amount })),
          }
        : reportedExpense(t);
    entries.push({
      id: t.id,
      date,
      type: t.type,
      item: t.item,
      notes: t.notes,
      category: t.category,
      ledger: t.tripId ?? "main",
      currency: t.currency,
      totalMinor: total,
      estimatedSplit: estimated,
      payers,
      shares,
      lines: t.lines,
    });
  }
  return { entries, transfers };
}
