import { prisma } from "@/lib/db";
import { getUserById } from "@/lib/users";
import {
  computeExpenseLines,
  computeSettlementLines,
  validateZeroSum,
} from "@/lib/transactions";
import { sendExpenseNotifications } from "@/lib/email";
import { sendDiscordNotification, type PreviousExpense } from "@/lib/discord";
import { getTripBySlug } from "@/lib/trips";
import { lockOpenTrip } from "@/lib/trip-lock";
import { validLedgerDate } from "@/lib/transaction-filters";
import { isCategory } from "@/lib/categories";
import { categoriseExpense } from "@/lib/categorise";
import type { CreateExpenseRequest, CreateTransactionRequest } from "@/lib/types";
import type { Transaction, Prisma } from "@/generated/prisma/client";
import { findPossibleDuplicate } from "@/lib/duplicates";

function isAmount(value: number) {
  return Number.isInteger(value) && Math.abs(value) <= 2_147_483_647;
}

/** Validate gross amounts too. A self-share or two fractional amounts can
 * cancel out in the net lines and otherwise bypass the database constraints. */
export function prepareEntry(body: CreateTransactionRequest, tripId: string | null, existingCategory?: string | null) {
  if (!body || !validLedgerDate(body.date)) return "Invalid transaction date";
  if (body.tripId != null && body.tripId !== tripId) return "Cannot change the ledger";
  const trip = tripId == null ? undefined : getTripBySlug(tripId);
  if (tripId != null && !trip) return "Unknown trip";
  if (body.currency != null && !(trip ? trip.currencies.some((c) => c.code === body.currency) : body.currency === "CAD")) {
    return "Currency not enabled for this ledger";
  }
  if (body.category != null && !(trip ? trip.categories.includes(body.category) : isCategory(body.category))) {
    return "Unknown category";
  }
  if (body.attachmentUrls != null && (!Array.isArray(body.attachmentUrls) ||
      body.attachmentUrls.some((a) => typeof a?.fileUrl !== "string" || typeof a?.fileName !== "string"))) {
    return "Invalid attachment";
  }
  if ((body.item != null && typeof body.item !== "string") ||
      (body.notes != null && typeof body.notes !== "string") ||
      (body.paymentMethod != null && typeof body.paymentMethod !== "string")) {
    return "Invalid transaction details";
  }
  const member = (id: number) => trip ? trip.memberIds.includes(id) : !!getUserById(id);
  if (!member(body.createdById)) return "Invalid creator";
  let item = body.item;
  let lines;
  if (body.type === "expense") {
    if (typeof item !== "string" || !item.trim()) return "Item is required";
    if (trip && !(body.category ?? existingCategory)) return "Category is required for trip expenses";
    if (!isAmount(body.totalAmountCents) || !body.totalAmountCents) return "Invalid expense total";
    for (const [label, amounts] of [["Payers", body.payers], ["Shares", body.shares]] as const) {
      if (!Array.isArray(amounts) || amounts.some((a) => !a || !member(a.userId) || !isAmount(a.amountCents))) {
        return `Invalid ${label.toLowerCase()}`;
      }
      if (new Set(amounts.map((a) => a.userId)).size !== amounts.length) return `Duplicate user in ${label.toLowerCase()}`;
      const sum = amounts.reduce((s, a) => s + a.amountCents, 0);
      if (sum !== body.totalAmountCents) return `${label} sum (${sum}) does not match total (${body.totalAmountCents})`;
    }
    if (body.payers.some((p) => p.amountCents === 0)) return "Each payer must have a nonzero amount";
    lines = computeExpenseLines(body.payers, body.shares);
  } else if (body.type === "settlement") {
    if (!member(body.fromUserId) || !member(body.toUserId)) return "Invalid settlement user";
    if (body.fromUserId === body.toUserId) return "From and To users must be different";
    if (!isAmount(body.amountCents) || body.amountCents <= 0) return "Settlement amount must be positive";
    lines = computeSettlementLines(body.fromUserId, body.toUserId, body.amountCents);
    if (!item || item === "Settlement") {
      item = `${getUserById(body.fromUserId)?.name} paid ${getUserById(body.toUserId)?.name}`;
    }
  } else {
    return "Invalid transaction type";
  }
  if (lines.some((l) => !isAmount(l.amount)) || !validateZeroSum(lines)) return "Invalid ledger amounts";
  return { lines, item };
}

/** Pick out image attachment URLs (Discord can only embed images, not PDFs). */
export function imageUrlsFrom(
  attachments: { fileUrl: string; fileName: string }[] | undefined | null
): string[] {
  if (!attachments) return [];
  return attachments
    .filter((a) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.fileName))
    .map((a) => a.fileUrl);
}

export async function savedImages(id: number, attachments?: CreateExpenseRequest["attachmentUrls"]) {
  if (attachments) return imageUrlsFrom(attachments);
  const existing = await prisma.attachment.findMany({ where: { transactionId: id } }).catch((error) => {
    console.error("Could not load attachments for notification:", error);
    return [];
  });
  return imageUrlsFrom(existing);
}

export async function notifyExpense(
  saved: Transaction & { lines: { id: number }[] },
  data: CreateExpenseRequest,
  previous?: PreviousExpense
) {
  let category = saved.category;
  // Omission allows classification. Explicit null is a deliberate clear.
  const autoLabel = !saved.tripId && !category && data.category === undefined;
  if (autoLabel) {
    await categoriseExpense(saved.id, saved.updatedAt);
  }
  if (!process.env.DISCORD_WEBHOOK_URL) return;

  if (autoLabel) {
    // Use the winning label, including a manual correction during the call.
    // Full edits replace the lines, so discard a superseded notification.
    const line = saved.lines[0];
    const current = await prisma.transaction.findUnique({
      where: {
        id: saved.id,
        ...(line ? { lines: { some: { id: line.id } } } : {
          item: saved.item, date: saved.date, totalAmountCents: saved.totalAmountCents, notes: saved.notes,
          lines: { none: {} },
        }),
      },
      select: { category: true },
    }).catch((error) => {
      console.error("Could not load category for notification:", error);
      return { category: null };
    });
    if (!current) return;
    category = current.category;
  }

  await sendDiscordNotification({
    ...(previous ? { type: "edited_expense" as const, previous } : { type: "expense" as const }),
    category,
    date: data.date,
    item: saved.item,
    notes: saved.notes,
    totalAmountCents: data.totalAmountCents,
    payers: data.payers,
    shares: data.shares,
    createdById: saved.createdById,
    imageUrls: previous ? await savedImages(saved.id, data.attachmentUrls) : imageUrlsFrom(data.attachmentUrls),
    tripName: saved.tripId ? getTripBySlug(saved.tripId)?.name : undefined,
    currency: saved.currency,
  }).catch((e) => console.error("Discord expense notification error:", e));
}

// A Discord override applies only to the exact duplicate the user reviewed.
export async function insertTransaction(
  tx: Prisma.TransactionClient,
  body: CreateTransactionRequest,
  confirmed: boolean | number = false
) {
  const prepared = prepareEntry(body, body?.tripId ?? null);
  if (typeof prepared === "string") return { error: prepared };
  const { lines, item } = prepared;

  await lockOpenTrip(tx, body.tripId);
  if (confirmed !== true) {
    const possibleDuplicate = await findPossibleDuplicate(tx, body);
    if (possibleDuplicate && possibleDuplicate.id !== confirmed) {
      return { possibleDuplicate };
    }
  }

  const created = await tx.transaction.create({
    data: {
      date: new Date(body.date + "T00:00:00Z"),
      type: body.type,
      item,
      notes: body.notes ?? null,
      totalAmountCents:
        body.type === "expense" ? body.totalAmountCents : body.amountCents,
      createdById: body.createdById,
      tripId: body.tripId ?? null,
      currency: body.currency ?? "CAD",
      paymentMethod: body.paymentMethod ?? null,
      category: (body.type === "expense" && body.category) || null,
      sharesJson: body.type === "expense" ? body.shares : undefined,
      payersJson: body.type === "expense" ? body.payers : undefined,
      lines: {
        create: lines.map((l) => ({
          userId: l.userId,
          amount: l.amount,
        })),
      },
      attachments: body.attachmentUrls
        ? {
            create: body.attachmentUrls.map((a) => ({
              fileUrl: a.fileUrl,
              fileName: a.fileName,
            })),
          }
        : undefined,
    },
  });

  // Fetch lines separately (workaround for Prisma 7 multi-include bug)
  const createdLines = await tx.transactionLine.findMany({
    where: { transactionId: created.id },
    include: { user: true },
  });

  return { saved: { ...created, lines: createdLines } };
}

type Created = NonNullable<Awaited<ReturnType<typeof insertTransaction>>["saved"]>;

async function emailChargedUsers(transaction: Created, body: CreateExpenseRequest) {
  const balanceResults = await prisma.transactionLine.groupBy({
    by: ["userId"],
    _sum: { amount: true },
    where: { transaction: { status: "confirmed", tripId: null } },
  });
  const balanceMap = new Map<number, number>();
  for (const r of balanceResults) {
    balanceMap.set(r.userId, r._sum.amount ?? 0);
  }

  const chargedUsers = transaction.lines
    .filter((l) => l.amount < 0)
    .map((l) => {
      const userInfo = getUserById(l.userId);
      return {
        userId: l.userId,
        name: l.user.name,
        email: userInfo?.email ?? null,
        amountCents: l.amount,
        balanceCents: balanceMap.get(l.userId) ?? 0,
      };
    });

  const creatorName = getUserById(body.createdById)?.name ?? "Someone";
  await sendExpenseNotifications(creatorName, transaction.item, chargedUsers);
}

/** Call after the enclosing database transaction has committed. */
export async function notifyNewExpense(transaction: Created, body: CreateExpenseRequest) {
  await Promise.all([
    notifyExpense(transaction, body),
    !body.tripId && emailChargedUsers(transaction, body).catch(() => console.error("Expense email failed")),
  ]);
}
