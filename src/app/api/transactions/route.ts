import { NextRequest, NextResponse, after } from "next/server";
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
import { getTransactionsPage, countUncategorised, editVersion } from "@/lib/transaction-query";
import { MAIN_EXPENSE } from "@/lib/main-expense";
import { lockOpenTrip, TripClosed } from "@/lib/trip-lock";
import { filtersFromParams, validLedgerDate, validLedgerId } from "@/lib/transaction-filters";
import { findPossibleDuplicate, type DuplicateResponse } from "@/lib/duplicates";
import { deleteWithSnapshot } from "@/lib/restore";
import { isCategory } from "@/lib/categories";
import { categoriseExpense } from "@/lib/categorise";
import type { CreateExpenseRequest, CreateTransactionRequest } from "@/lib/types";
import type { Transaction } from "@/generated/prisma/client";

// Allow time for the classifier's retry, then the webhook and optional chart.
export const maxDuration = 90;

type Amounts = { userId: number; amountCents: number }[];

function isAmount(value: number) {
  return Number.isInteger(value) && Math.abs(value) <= 2_147_483_647;
}

/** Validate gross amounts too. A self-share or two fractional amounts can
 * cancel out in the net lines and otherwise bypass the database constraints. */
function prepareEntry(body: CreateTransactionRequest, tripId: string | null, existingCategory?: string | null) {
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
function imageUrlsFrom(
  attachments: { fileUrl: string; fileName: string }[] | undefined | null
): string[] {
  if (!attachments) return [];
  return attachments
    .filter((a) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(a.fileName))
    .map((a) => a.fileUrl);
}

async function savedImages(id: number, attachments?: CreateExpenseRequest["attachmentUrls"]) {
  if (attachments) return imageUrlsFrom(attachments);
  const existing = await prisma.attachment.findMany({ where: { transactionId: id } }).catch((error) => {
    console.error("Could not load attachments for notification:", error);
    return [];
  });
  return imageUrlsFrom(existing);
}

function queueExpenseNotification(
  saved: Transaction & { lines: { id: number }[] },
  data: CreateExpenseRequest,
  previous?: PreviousExpense
) {
  after(async () => {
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
  });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const page = Number(searchParams.get("page") ?? "1");
  const limit = Number(searchParams.get("limit") ?? "20");
  // offset (rows already loaded) takes precedence over page when given
  const skip = searchParams.has("offset") ? Number(searchParams.get("offset")) : (page - 1) * limit;
  if (!validLedgerId(page) || !validLedgerId(limit) || (skip !== 0 && !validLedgerId(skip))) {
    return NextResponse.json({ error: "Invalid pagination" }, { status: 400 });
  }
  // trip=<slug> returns that trip's entries; otherwise main ledger only
  const tripId = searchParams.get("trip");

  try {
    const { transactions, total } = await getTransactionsPage({
      tripId: tripId ?? null,
      skip,
      take: limit,
      filters: filtersFromParams(searchParams),
    });

    return NextResponse.json({
      transactions,
      total,
      uncategorised: tripId ? undefined : await countUncategorised(),
      page,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error("Failed to fetch transactions:", error);
    return NextResponse.json(
      { error: "Failed to fetch transactions" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { id } = (await request.json().catch(() => null)) ?? {};
    if (!validLedgerId(id)) {
      return NextResponse.json({ error: "Missing transaction id" }, { status: 400 });
    }

    // Fetch transaction details before deleting (for discord notification)
    const transaction = await prisma.transaction.findUnique({ where: { id } });
    if (!transaction) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    if (transaction.transferJson) {
      return NextResponse.json({ error: "Trip closures cannot be deleted" }, { status: 403 });
    }
    const deleted = await deleteWithSnapshot(transaction);
    if (deleted.length === 0) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    // Send discord notification
    await sendDiscordNotification({
      type: "deletion",
      item: transaction.conversionBatchId
        ? `${getTripBySlug(transaction.tripId ?? "")?.name ?? "Trip"} currency conversion`
        : transaction.item,
      transactionType: transaction.type as "expense" | "settlement",
      totalAmountCents: transaction.totalAmountCents,
      date: transaction.date.toISOString().split("T")[0],
      tripName: transaction.tripId ? getTripBySlug(transaction.tripId)?.name : undefined,
      currency: transaction.currency,
    }).catch((e) => console.error("Discord deletion notification error:", e));

    // The page offers to put it back (POST /api/transactions/restore)
    return NextResponse.json({ success: true, deleted });
  } catch (error) {
    if (error instanceof TripClosed) return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("Failed to delete transaction:", error);
    return NextResponse.json({ error: "Failed to delete transaction" }, { status: 500 });
  }
}

/**
 * Set only the category of a main-ledger expense. Kept apart from PUT so that
 * labelling an old entry can't touch its amounts, and doesn't post to Discord.
 */
export async function PATCH(request: NextRequest) {
  try {
    const { id, category } = (await request.json().catch(() => null)) ?? {};
    if (!validLedgerId(id)) {
      return NextResponse.json({ error: "Missing transaction id" }, { status: 400 });
    }
    if (category !== null && !isCategory(category)) {
      return NextResponse.json({ error: "Unknown category" }, { status: 400 });
    }
    const { count } = await prisma.transaction.updateMany({
      where: { id, ...MAIN_EXPENSE },
      data: { category },
    });
    if (count === 0) {
      return NextResponse.json({ error: "Expense not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to set category:", error);
    return NextResponse.json({ error: "Failed to set category" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) ?? {};
    const { id, editVersion: expectedVersion, ...data } = body as { id: number; editVersion?: string } & CreateTransactionRequest;

    if (!validLedgerId(id)) {
      return NextResponse.json({ error: "Missing transaction id" }, { status: 400 });
    }

    const existing = await prisma.transaction.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    if (existing.transferJson) {
      return NextResponse.json({ error: "Trip closures cannot be edited" }, { status: 403 });
    }
    if (existing.conversionBatchId) {
      return NextResponse.json({ error: "Currency conversions cannot be edited" }, { status: 403 });
    }
    if (existing.type !== data.type) {
      return NextResponse.json({ error: "Cannot change transaction type" }, { status: 400 });
    }
    const prepared = prepareEntry(data, existing.tripId, existing.category);
    if (typeof prepared === "string") return NextResponse.json({ error: prepared }, { status: 400 });
    const { lines, item } = prepared;

    // Settlements keep who paid whom only in their lines; read them before the
    // update replaces them, for the "Changed" lines in the notification.
    const previousLines =
      existing.type === "settlement"
        ? await prisma.transactionLine.findMany({ where: { transactionId: id } })
        : [];
    const previousDate = existing.date.toISOString().split("T")[0];

    // Update transaction atomically: delete old lines, create new ones
    const saved = await prisma.$transaction(async (tx) => {
      await lockOpenTrip(tx, existing.tripId);
      // Serialize edits before deleting lines. Otherwise two edits can both
      // delete the old lines and append two independent replacement sets.
      const current = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT "updatedAt" FROM "Transaction" WHERE id = ${id} FOR UPDATE
      `;
      if (current[0]?.updatedAt.getTime() !== existing.updatedAt.getTime()) return null;
      if (expectedVersion !== undefined) {
        const revisions = await tx.transactionLine.findMany({ where: { transactionId: id }, select: { id: true } });
        if (editVersion(current[0].updatedAt, revisions) !== expectedVersion) return null;
      }
      await tx.transactionLine.deleteMany({ where: { transactionId: id } });

      // Delete old attachments if new ones provided
      if (data.attachmentUrls) {
        await tx.attachment.deleteMany({ where: { transactionId: id } });
      }

      return tx.transaction.update({
        where: { id },
        include: { lines: { select: { id: true }, take: 1 } },
        data: {
          date: new Date(data.date + "T00:00:00Z"),
          type: data.type,
          item,
          notes: data.notes ?? null,
          totalAmountCents: data.type === "expense" ? data.totalAmountCents : data.amountCents,
          createdById: data.createdById,
          // Trip metadata: only overwrite when provided, otherwise keep existing
          currency: data.currency ?? undefined,
          paymentMethod: data.paymentMethod,
          // On the main ledger it can also be cleared
          category: data.type === "settlement" ? null : existing.tripId ? data.category ?? undefined : data.category,
          sharesJson: data.type === "expense" ? data.shares : undefined,
          payersJson: data.type === "expense" ? data.payers : undefined,
          lines: {
            create: lines.map((l) => ({ userId: l.userId, amount: l.amount })),
          },
          attachments: data.attachmentUrls
            ? { create: data.attachmentUrls.map((a: { fileUrl: string; fileName: string }) => ({ fileUrl: a.fileUrl, fileName: a.fileName })) }
            : undefined,
        },
      });
    });

    if (!saved) {
      return NextResponse.json({ error: "Entry changed during the edit. Reload and retry." }, { status: 409 });
    }

    if (data.type === "expense") {
      queueExpenseNotification(saved, data, {
        item: existing.item,
        currency: existing.currency,
        date: previousDate,
        totalAmountCents: existing.totalAmountCents,
        notes: existing.notes,
        payers: existing.payersJson as Amounts | null,
        shares: existing.sharesJson as Amounts | null,
      });
    } else if (data.type === "settlement") {
      const previousFrom = previousLines.find((l) => l.amount > 0);
      const previousTo = previousLines.find((l) => l.amount < 0);
      await sendDiscordNotification({
        type: "edited_settlement",
        previous: previousFrom && previousTo
          ? {
              date: previousDate,
              amountCents: existing.totalAmountCents ?? previousFrom.amount,
              currency: existing.currency,
              fromUserId: previousFrom.userId,
              toUserId: previousTo.userId,
              notes: existing.notes,
            }
          : undefined,
        date: data.date,
        item,
        notes: data.notes ?? null,
        fromUserId: data.fromUserId,
        toUserId: data.toUserId,
        amountCents: data.amountCents,
        createdById: data.createdById,
        imageUrls: await savedImages(id, data.attachmentUrls),
        tripName: saved.tripId ? getTripBySlug(saved.tripId)?.name : undefined,
        currency: saved.currency,
      }).catch((e) => console.error("Discord edit notification error:", e));
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof TripClosed) return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("Failed to update transaction:", error);
    return NextResponse.json({ error: "Failed to update transaction" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body: CreateTransactionRequest = await request.json().catch(() => null);

    const prepared = prepareEntry(body, body?.tripId ?? null);
    if (typeof prepared === "string") return NextResponse.json({ error: prepared }, { status: 400 });
    const { lines, item } = prepared;

    const transaction = await prisma.$transaction(async (tx) => {
      await lockOpenTrip(tx, body.tripId);
      if (body.confirmDuplicate !== true) {
        const possibleDuplicate = await findPossibleDuplicate(tx, body);
        if (possibleDuplicate) {
          const payload: DuplicateResponse = { error: "Possible duplicate", possibleDuplicate };
          return NextResponse.json(payload, { status: 409 });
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

      return { ...created, lines: createdLines };
    });

    if (transaction instanceof NextResponse) return transaction;

    // Email notifications reference the MAIN balance, so skip them for trip entries
    if (body.type === "expense" && !body.tripId) {
      after(async () => {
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
        await sendExpenseNotifications(creatorName, item, chargedUsers);
      });
    }

    if (body.type === "expense") {
      queueExpenseNotification(transaction, body);
    } else if (body.type === "settlement") {
      await sendDiscordNotification({
        type: "settlement",
        date: body.date,
        item,
        notes: body.notes ?? null,
        fromUserId: body.fromUserId,
        toUserId: body.toUserId,
        amountCents: body.amountCents,
        createdById: body.createdById,
        imageUrls: imageUrlsFrom(body.attachmentUrls),
        tripName: body.tripId ? getTripBySlug(body.tripId)?.name : undefined,
        currency: body.currency,
      }).catch((e) => console.error("Discord notification error:", e));
    }

    return NextResponse.json({ id: transaction.id }, { status: 201 });
  } catch (error) {
    if (error instanceof TripClosed) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Failed to create transaction:", error);
    return NextResponse.json(
      { error: "Failed to create transaction" },
      { status: 500 }
    );
  }
}
