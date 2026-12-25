import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { getUserById } from "@/lib/users";
import { validateZeroSum } from "@/lib/transactions";

/**
 * Undo for deletes. Deleting hands back a full copy of what was removed; the
 * page keeps it for a few seconds and posts it back if the person taps Undo.
 * Nothing extra is stored, so there is no trash to empty.
 */
export interface DeletedEntry {
  id: number;
  date: string; // YYYY-MM-DD
  type: "expense" | "settlement";
  item: string;
  notes: string | null;
  totalAmountCents: number | null;
  createdById: number;
  status: "pending" | "confirmed";
  createdAt: string;
  tripId: string | null;
  currency: string;
  paymentMethod: string | null;
  category: string | null;
  sharesJson: unknown;
  payersJson: unknown;
  conversionBatchId: string | null;
  transferJson: unknown;
  lines: { userId: number; amount: number }[];
  attachments: { fileUrl: string; fileName: string }[];
}

/**
 * Delete entries and return a copy of them. One transaction, so an edit can't
 * slip in between the copy and the delete.
 */
export async function deleteWithSnapshot(where: Prisma.TransactionWhereInput): Promise<DeletedEntry[]> {
  return prisma.$transaction(
    async (tx) => {
      const deleted = await snapshotEntries(tx, where);
      // Lines and attachments go with them (cascade)
      await tx.transaction.deleteMany({ where });
      return deleted;
    },
    { isolationLevel: "RepeatableRead" }
  );
}

async function snapshotEntries(
  tx: Prisma.TransactionClient,
  where: Prisma.TransactionWhereInput
): Promise<DeletedEntry[]> {
  const entries = await tx.transaction.findMany({ where, orderBy: { id: "asc" } });
  const ids = entries.map((t) => t.id);
  const lines = await tx.transactionLine.findMany({ where: { transactionId: { in: ids } }, orderBy: { id: "asc" } });
  const attachments = await tx.attachment.findMany({ where: { transactionId: { in: ids } }, orderBy: { id: "asc" } });
  return entries.map((t) => ({
    id: t.id,
    date: t.date.toISOString().split("T")[0],
    type: t.type,
    item: t.item,
    notes: t.notes,
    totalAmountCents: t.totalAmountCents,
    createdById: t.createdById,
    status: t.status,
    createdAt: t.createdAt.toISOString(),
    tripId: t.tripId,
    currency: t.currency,
    paymentMethod: t.paymentMethod,
    category: t.category,
    sharesJson: t.sharesJson,
    payersJson: t.payersJson,
    conversionBatchId: t.conversionBatchId,
    transferJson: t.transferJson,
    lines: lines
      .filter((l) => l.transactionId === t.id)
      .map((l) => ({ userId: l.userId, amount: l.amount })),
    attachments: attachments
      .filter((a) => a.transactionId === t.id)
      .map((a) => ({ fileUrl: a.fileUrl, fileName: a.fileName })),
  }));
}

/** What's wrong with a restore request, or null if it can go ahead. */
export function checkRestorable(entries: DeletedEntry[]): string | null {
  if (!Array.isArray(entries) || entries.length === 0) return "Nothing to restore";
  // One delete removes one entry, or the linked halves of one conversion
  const [{ tripId, conversionBatchId }] = entries;
  if (entries.length > 1 && !conversionBatchId) return "Entries don't belong together";
  if (new Set(entries.map((e) => e.id)).size !== entries.length) return "Malformed entry";
  for (const e of entries) {
    if (e.tripId !== tripId || e.conversionBatchId !== conversionBatchId) return "Entries don't belong together";
    if (!Number.isInteger(e.id) || !Array.isArray(e.lines) || !Array.isArray(e.attachments)) {
      return "Malformed entry";
    }
    if (e.lines.some((l) => !Number.isInteger(l.amount) || !getUserById(l.userId))) {
      return "Malformed entry";
    }
    if (!validateZeroSum(e.lines)) return "Entry lines do not sum to zero";
  }
  return null;
}

/**
 * Put the entries back as they were, under their old ids, so links to them
 * still work. All or nothing: a currency conversion is a linked pair.
 */
export async function restoreEntries(entries: DeletedEntry[]): Promise<void> {
  const json = (value: unknown) => (value == null ? undefined : (value as Prisma.InputJsonValue));
  await prisma.$transaction(async (tx) => {
    for (const e of entries) {
      await tx.transaction.create({
        data: {
          id: e.id,
          date: new Date(`${e.date}T00:00:00Z`),
          type: e.type,
          item: e.item,
          notes: e.notes,
          totalAmountCents: e.totalAmountCents,
          createdById: e.createdById,
          status: e.status,
          createdAt: new Date(e.createdAt),
          tripId: e.tripId,
          currency: e.currency,
          paymentMethod: e.paymentMethod,
          category: e.category,
          sharesJson: json(e.sharesJson),
          payersJson: json(e.payersJson),
          conversionBatchId: e.conversionBatchId,
          transferJson: json(e.transferJson),
          lines: { create: e.lines.map((l) => ({ userId: l.userId, amount: l.amount })) },
          attachments: {
            create: e.attachments.map((a) => ({ fileUrl: a.fileUrl, fileName: a.fileName })),
          },
        },
      });
    }
  });
}
