import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/db";
import { sendDiscordNotification } from "@/lib/discord";
import { getTripBySlug } from "@/lib/trips";
import { getTransactionsPage, countUncategorised, editVersion } from "@/lib/transaction-query";
import { MAIN_EXPENSE } from "@/lib/main-expense";
import { lockOpenTrip, TripClosed } from "@/lib/trip-lock";
import { filtersFromParams, validLedgerId } from "@/lib/transaction-filters";
import { deleteWithSnapshot } from "@/lib/restore";
import { isCategory } from "@/lib/categories";
import type { CreateTransactionRequest } from "@/lib/types";
import { prepareEntry, insertTransaction, notifyExpense, notifyNewExpense, savedImages, imageUrlsFrom } from "@/lib/create-transaction";

// Allow time for the classifier's retry, then the webhook and optional chart.
export const maxDuration = 90;

type Amounts = { userId: number; amountCents: number }[];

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
      after(() => notifyExpense(saved, data, {
        item: existing.item,
        currency: existing.currency,
        date: previousDate,
        totalAmountCents: existing.totalAmountCents,
        notes: existing.notes,
        payers: existing.payersJson as Amounts | null,
        shares: existing.sharesJson as Amounts | null,
      }));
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

    const result = await prisma.$transaction((tx) => insertTransaction(tx, body, body?.confirmDuplicate === true));
    if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
    if (!result.saved) {
      return NextResponse.json({ error: "Possible duplicate", possibleDuplicate: result.possibleDuplicate }, { status: 409 });
    }
    const transaction = result.saved;
    if (body.type === "expense") {
      after(() => notifyNewExpense(transaction, body));
    } else {
      await sendDiscordNotification({
        type: "settlement",
        date: body.date,
        item: transaction.item,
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
