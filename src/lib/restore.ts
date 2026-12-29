import { createHmac, timingSafeEqual } from "node:crypto";
import { lockOpenTrip } from "@/lib/trip-lock";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";

/**
 * Undo for deletes. Deleting hands back a full copy of what was removed; the
 * page keeps it for a few seconds and posts it back if the person taps Undo.
 * Nothing extra is stored, so there is no trash to empty.
 */
export interface DeletedEntry {
  undo?: { expires: number; signature: string }; // carried on the first entry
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

// The browser returns the snapshot verbatim. Authenticate the entire ordered
// batch, including the expiry, so no field or conversion half can be changed.
function signSnapshot(entries: DeletedEntry[], expires: number) {
  const secret = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!secret) throw new Error("Missing database configuration for undo");
  return createHmac("sha256", secret)
    .update("ledger-undo-v1\0")
    .update(JSON.stringify([expires, entries]))
    .digest();
}

/**
 * Delete entries and return a copy of them. One transaction, so an edit can't
 * slip in between the copy and the delete.
 */
export async function deleteWithSnapshot(entry: {
  id: number;
  tripId: string | null;
  conversionBatchId: string | null;
}): Promise<DeletedEntry[]> {
  return prisma.$transaction(async (tx) => {
    const { id, tripId, conversionBatchId } = entry;
    await lockOpenTrip(tx, tripId);
    // Take the same parent lock as PUT before reading the child rows.
    const locked = await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${id} FOR UPDATE`;
    if (!Array.isArray(locked) || !locked.length) return [];
    const where = { tripId, conversionBatchId, ...(conversionBatchId ? {} : { id }) };
    const deleted = await snapshotEntries(tx, where);
    if (!deleted.some((e) => e.id === id)) return [];
    const expires = Date.now() + 5 * 60_000;
    deleted[0].undo = { expires, signature: signSnapshot(deleted, expires).toString("hex") };
    // Lines and attachments go with them (cascade)
    await tx.transaction.deleteMany({ where });
    return deleted;
  });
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
  const proof = entries[0]?.undo;
  if (!proof || !Number.isSafeInteger(proof.expires) || typeof proof.signature !== "string" ||
      !/^[a-f0-9]{64}$/.test(proof.signature)) return "Invalid undo request";
  if (proof.expires < Date.now()) return "Undo has expired";
  const first = { ...entries[0] };
  delete first.undo;
  const expected = signSnapshot([first, ...entries.slice(1)], proof.expires);
  if (!timingSafeEqual(expected, Buffer.from(proof.signature, "hex"))) return "Invalid undo request";
  return null;
}

/**
 * Put the entries back as they were, under their old ids, so links to them
 * still work. All or nothing: a currency conversion is a linked pair.
 */
export async function restoreEntries(entries: DeletedEntry[]): Promise<void> {
  const json = (value: unknown) => (value == null ? undefined : (value as Prisma.InputJsonValue));
  await prisma.$transaction(async (tx) => {
    await lockOpenTrip(tx, entries[0].tripId);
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
