import { NextRequest, NextResponse } from "next/server";
import { TripClosed } from "@/lib/trip-lock";
import { Prisma } from "@/generated/prisma/client";
import { getTripBySlug } from "@/lib/trips";
import { sendDiscordNotification } from "@/lib/discord";
import { checkRestorable, restoreEntries, type DeletedEntry } from "@/lib/restore";

/** POST /api/transactions/restore: undo a delete, given what it returned. */
export async function POST(request: NextRequest) {
  try {
    const { entries } = ((await request.json().catch(() => null)) ?? {}) as { entries: DeletedEntry[] };
    const problem = checkRestorable(entries);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const { tripId } = entries[0];
    await restoreEntries(entries);

    const [first] = entries;
    const tripName = tripId ? getTripBySlug(tripId)?.name : undefined;
    await sendDiscordNotification({
      type: "restored",
      item: first.conversionBatchId ? `${tripName ?? "Trip"} currency conversion` : first.item,
      transactionType: first.type,
      totalAmountCents: first.totalAmountCents,
      date: first.date,
      tripName,
      currency: first.currency,
    }).catch((e) => console.error("Discord restore notification error:", e));

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof TripClosed) return NextResponse.json({ error: error.message }, { status: 403 });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "Already restored" }, { status: 409 });
    }
    console.error("Failed to restore transaction:", error);
    return NextResponse.json({ error: "Failed to restore transaction" }, { status: 500 });
  }
}
