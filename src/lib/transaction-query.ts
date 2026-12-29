import { prisma } from "@/lib/db";
import { MAIN_EXPENSE } from "@/lib/main-expense";
import { currentTransfers } from "@/lib/trip-categories";
import { getUserById } from "@/lib/users";
import type { TransactionWithDetails, TransactionLineDetail, TripTransferSummary } from "@/lib/types";
import type { TransactionFilters } from "@/lib/transaction-filters";

type Split = { userId: number; amountCents: number }[];

const UNCATEGORISED_EXPENSE = {
  category: null,
  ...MAIN_EXPENSE,
};

/** Main-ledger expenses that still need a category. */
export function countUncategorised(): Promise<number> {
  return prisma.transaction.count({ where: UNCATEGORISED_EXPENSE });
}

// A full edit always replaces the lines. A category update keeps them, so
// a background label doesn't invalidate an open amount editor. Self-only
// trip expenses have no lines and use the transaction timestamp instead.
export function editVersion(updatedAt: Date, lines: { id: number }[]) {
  return lines.length ? String(Math.max(...lines.map(l => l.id))) : updatedAt.toISOString();
}

/**
 * Fetch one page of transactions, newest first, in the shape the client renders.
 * The single source for both the server-rendered Transactions page and
 * GET /api/transactions. Add new fields here so neither path drifts.
 *
 * tripId: a trip slug for that trip's entries, or null for the main ledger.
 */
export async function getTransactionsPage({
  tripId,
  skip,
  take,
  filters = {},
}: {
  tripId: string | null;
  skip: number;
  take: number;
  filters?: TransactionFilters;
}): Promise<{ transactions: TransactionWithDetails[]; total: number }> {
  // Workaround: Prisma 7 PrismaPg adapter is extremely slow with concurrent queries
  // and multiple includes. Query sequentially and merge in application code.
  const q = filters.q?.trim();
  const where = {
    tripId,
    ...(filters.id ? { id: filters.id } : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.userId ? { lines: { some: { userId: filters.userId } } } : {}),
    // Under AND, so it adds to the type filter instead of replacing it
    ...(filters.category
      ? {
          AND:
            filters.category === "none"
              ? UNCATEGORISED_EXPENSE
              : { ...MAIN_EXPENSE, category: filters.category },
        }
      : {}),
    ...(filters.from || filters.to
      ? {
          date: {
            ...(filters.from ? { gte: new Date(filters.from) } : {}),
            ...(filters.to ? { lte: new Date(filters.to) } : {}),
          },
        }
      : {}),
    ...(q
      ? {
          OR: [
            { item: { contains: q, mode: "insensitive" as const } },
            { notes: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };
  // The edit version must describe the same snapshot as the displayed
  // amounts, even if a concurrent edit replaces every line between queries.
  const { baseTransactions, total, lines, attachments } = await prisma.$transaction(async tx => {
    const baseTransactions = await tx.transaction.findMany({
      where,
      include: { createdBy: true },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      skip,
      take,
    });
    const total = await tx.transaction.count({ where });
    const txIds = baseTransactions.map((t) => t.id);
    const lines = await tx.transactionLine.findMany({
      where: { transactionId: { in: txIds } },
      include: { user: true },
    });
    const attachments = await tx.attachment.findMany({
      where: { transactionId: { in: txIds } },
    });
    return { baseTransactions, total, lines, attachments };
  }, { isolationLevel: "RepeatableRead", maxWait: 15000, timeout: 30000 });

  if (baseTransactions.length === 0) return { transactions: [], total };

  const transfers = await currentTransfers(baseTransactions);

  const linesMap = new Map<number, typeof lines>();
  for (const l of lines) {
    const arr = linesMap.get(l.transactionId) ?? [];
    arr.push(l);
    linesMap.set(l.transactionId, arr);
  }
  const attachMap = new Map<number, typeof attachments>();
  for (const a of attachments) {
    const arr = attachMap.get(a.transactionId) ?? [];
    arr.push(a);
    attachMap.set(a.transactionId, arr);
  }

  const transactions = baseTransactions.map((t): TransactionWithDetails => ({
    id: t.id,
    date: t.date.toISOString().split("T")[0],
    type: t.type as "expense" | "settlement",
    item: t.item,
    notes: t.notes,
    totalAmountCents: t.totalAmountCents,
    status: t.status as "pending" | "confirmed",
    createdBy: { id: t.createdBy.id, name: t.createdBy.name },
    lines: (linesMap.get(t.id) ?? []).map(
      (l): TransactionLineDetail => ({
        userId: l.user.id,
        userName: l.user.name,
        amount: l.amount,
        color: getUserById(l.user.id)?.color ?? "#6B7280",
      })
    ),
    attachments: (attachMap.get(t.id) ?? []).map((a) => ({
      id: a.id,
      fileUrl: a.fileUrl,
      fileName: a.fileName,
    })),
    createdAt: t.createdAt.toISOString(),
    editVersion: editVersion(t.updatedAt, linesMap.get(t.id) ?? []),
    tripId: t.tripId,
    currency: t.currency,
    paymentMethod: t.paymentMethod,
    category: t.category,
    shares: (t.sharesJson as Split | null) ?? null,
    payers: (t.payersJson as Split | null) ?? null,
    conversionBatchId: t.conversionBatchId,
    transfer: t.transferJson
      ? transfers.get((t.transferJson as unknown as TripTransferSummary).tripSlug)
      : null,
  }));

  return { transactions, total };
}
