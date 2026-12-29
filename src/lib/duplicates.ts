import type { Prisma } from "@/generated/prisma/client";
import { getUserById } from "@/lib/users";
import { getTripBySlug, formatMoney } from "@/lib/trips";
import { centsToDisplay } from "@/lib/utils";
import type { CreateTransactionRequest } from "@/lib/types";

/** An existing entry that a new one looks like a copy of. */
export interface PossibleDuplicate {
  id: number;
  item: string;
  date: string; // YYYY-MM-DD
  amount: string; // formatted in the entry's currency
  payer: string; // who paid, e.g. "Sam" or "Sam and Alex"
}

/** Sent back (with status 409) instead of saving, until the form confirms. */
export interface DuplicateResponse {
  error: string;
  possibleDuplicate: PossibleDuplicate;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function joinNames(userIds: number[]): string {
  const names = userIds.map((id) => getUserById(id)?.name ?? "?");
  if (names.length <= 1) return names[0] ?? "?";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Look for an entry the new one probably repeats.
 *
 * Expenses: same ledger (main, or the same trip), same currency, same total,
 * dated within one day. Settlements: the same person paying the same person
 * the same amount, within one day. Currency conversions and trip-close
 * transfers are made by the app, so they never count as a match.
 *
 * When several match, the one dated closest (then added most recently) wins.
 */
export async function findPossibleDuplicate(
  tx: Prisma.TransactionClient,
  body: CreateTransactionRequest
): Promise<PossibleDuplicate | null> {
  const amount = body.type === "expense" ? body.totalAmountCents : body.amountCents;
  const date = new Date(body.date + "T00:00:00Z");
  if (!Number.isFinite(amount) || Number.isNaN(date.getTime())) return null;

  const tripId = body.tripId ?? null;
  const currency = body.currency ?? "CAD";

  // Serialize competing checks through the insert. Matching candidates
  // always share the amount. Trip inserts already hold their trip lock.
  if (!tripId) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1, ${amount}::int)`;
  }
  const candidates = await tx.transaction.findMany({
    where: {
      type: body.type,
      tripId,
      currency,
      totalAmountCents: amount,
      conversionBatchId: null,
      date: {
        gte: new Date(date.getTime() - DAY_MS),
        lte: new Date(date.getTime() + DAY_MS),
      },
    },
    select: {
      id: true,
      item: true,
      date: true,
      createdAt: true,
      payersJson: true,
      transferJson: true,
    },
  });
  const usable = candidates.filter((c) => c.transferJson === null);
  if (usable.length === 0) return null;

  // Fetched separately (Prisma 7 + Neon: no nested includes, sequential queries)
  const lines = await tx.transactionLine.findMany({
    where: { transactionId: { in: usable.map((c) => c.id) } },
    select: { transactionId: true, userId: true, amount: true },
  });
  const linesFor = (id: number) => lines.filter((l) => l.transactionId === id);

  const matches = usable.filter((c) => {
    if (body.type !== "settlement") return true;
    const own = linesFor(c.id);
    return (
      own.some((l) => l.userId === body.fromUserId && l.amount > 0) &&
      own.some((l) => l.userId === body.toUserId && l.amount < 0)
    );
  });
  if (matches.length === 0) return null;

  matches.sort(
    (a, b) =>
      Math.abs(a.date.getTime() - date.getTime()) -
        Math.abs(b.date.getTime() - date.getTime()) ||
      b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id
  );
  const match = matches[0];

  // Older entries have no payersJson; whoever came out ahead paid.
  const stored = match.payersJson as { userId: number }[] | null;
  const payerIds =
    Array.isArray(stored) && stored.length > 0
      ? stored.map((p) => p.userId)
      : linesFor(match.id)
          .filter((l) => amount < 0 ? l.amount < 0 : l.amount > 0)
          .map((l) => l.userId);

  const tripCurrency = tripId
    ? getTripBySlug(tripId)?.currencies.find((c) => c.code === currency)
    : undefined;

  return {
    id: match.id,
    item: match.item,
    date: match.date.toISOString().split("T")[0],
    amount: tripCurrency ? formatMoney(amount, tripCurrency) : centsToDisplay(amount),
    payer: joinNames([...new Set(payerIds)]),
  };
}
