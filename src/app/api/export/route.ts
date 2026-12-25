import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getTransactionsPage } from "@/lib/transaction-query";
import { filtersFromParams } from "@/lib/transaction-filters";
import { toCsv } from "@/lib/export";
import { todayString } from "@/lib/utils";

/** Far more than the ledger will ever hold. */
const ALL = 100_000;

/**
 * GET /api/export              main ledger as CSV; takes the same filters as the list
 * GET /api/export?trip=<slug>  one trip as CSV
 * GET /api/export?format=json  everything in the database, as a backup
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const today = todayString();
  try {
    if (searchParams.get("format") === "json") {
      // One transaction, so an entry added halfway can't end up in only part of
      // the file. One query at a time: the Prisma pg adapter is slow otherwise.
      const backup = await prisma.$transaction(
        async (tx) => ({
          exportedAt: new Date().toISOString(),
          // Email addresses stay out of the file
          users: await tx.user.findMany({ select: { id: true, name: true }, orderBy: { id: "asc" } }),
          trips: await tx.tripMeta.findMany(),
          transactions: await tx.transaction.findMany({ orderBy: { id: "asc" } }),
          lines: await tx.transactionLine.findMany({ orderBy: { id: "asc" } }),
          attachments: await tx.attachment.findMany({ orderBy: { id: "asc" } }),
        }),
        { isolationLevel: "RepeatableRead", timeout: 30_000 }
      );
      return download(JSON.stringify(backup, null, 1), "application/json", `big-brain-backup-${today}.json`);
    }

    const trip = searchParams.get("trip");
    const { transactions } = await getTransactionsPage({
      tripId: trip,
      skip: 0,
      take: ALL,
      filters: filtersFromParams(searchParams),
    });
    return download(toCsv(transactions), "text/csv; charset=utf-8", `${trip ?? "big-brain-ledger"}-${today}.csv`);
  } catch (error) {
    console.error("Export failed:", error);
    return NextResponse.json({ error: "Export failed" }, { status: 500 });
  }
}

function download(body: string, type: string, filename: string): NextResponse {
  return new NextResponse(body, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
      "Cache-Control": "no-store",
    },
  });
}
