import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getTripBySlug } from "@/lib/trips";
import { sendDiscordNotification } from "@/lib/discord";
import { checkRestorable, restoreEntries, type DeletedEntry } from "@/lib/restore";

/** POST /api/transactions/restore: undo a delete, given what it returned. */
export async function POST(request: NextRequest) {
  try {
    const { entries } = (await request.json()) as { entries: DeletedEntry[] };
    const problem = checkRestorable(entries);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const existing = await prisma.transaction.count({ where: { id: { in: entries.map((e) => e.id) } } });
    if (existing > 0) {
      return NextResponse.json({ error: "Already restored" }, { status: 409 });
    }
    // Only ids that were handed out before; a made-up one would block a later entry
    const [{ last }] = await prisma.$queryRaw<{ last: number }[]>`SELECT last_value::int AS last FROM "Transaction_id_seq"`;
    if (entries.some((e) => e.id < 1 || e.id > last)) {
      return NextResponse.json({ error: "Malformed entry" }, { status: 400 });
    }
    // A trip may have been closed in the seconds since the delete
    const { tripId } = entries[0];
    if (tripId) {
      const meta = await prisma.tripMeta.findUnique({ where: { slug: tripId } });
      if (meta?.transferredAt) {
        return NextResponse.json({ error: "This trip has been closed since" }, { status: 403 });
      }
    }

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
    console.error("Failed to restore transaction:", error);
    return NextResponse.json({ error: "Failed to restore transaction" }, { status: 500 });
  }
}
