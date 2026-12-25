import { prisma } from "@/lib/db";
import { getTripBySlug } from "@/lib/trips";
import { countsAsSpending } from "@/lib/categories";
import { resolveSplit, type Split } from "@/lib/entry-split";
import { todayString } from "@/lib/utils";

/** Something the group did around this date in an earlier year. */
export interface Memory {
  id: number;
  item: string;
  date: string; // YYYY-MM-DD
  yearsAgo: number;
  people: number[];
  tripSlug: string | null;
  tripName: string | null;
  photoUrl: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Days either side of today that still count as "around now". */
const WINDOW_DAYS = 3;
/** Trips that were never real. */
const SKIP_TRIPS = ["testtrip"];
const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** At most one memory per past year: the closest day, then the biggest outing. */
export async function getMemories(today = todayString()): Promise<Memory[]> {
  const [year, month, day] = today.split("-").map(Number);
  const oldest = await prisma.transaction.findFirst({ orderBy: { date: "asc" }, select: { date: true } });
  if (!oldest) return [];

  const targets: { yearsAgo: number; at: number }[] = [];
  for (let y = year - 1; y >= oldest.date.getUTCFullYear() - 1; y--) {
    targets.push({ yearsAgo: year - y, at: Date.UTC(y, month - 1, day) });
  }
  const candidates = await prisma.transaction.findMany({
    where: {
      type: "expense",
      status: "confirmed",
      conversionBatchId: null,
      totalAmountCents: { gt: 0 },
      OR: targets.map(({ at }) => ({
        date: { gte: new Date(at - WINDOW_DAYS * DAY_MS), lte: new Date(at + WINDOW_DAYS * DAY_MS) },
      })),
    },
    include: { lines: true },
  });

  const picked = targets.flatMap(({ yearsAgo, at }) => {
    const distance = (d: Date) => Math.abs(d.getTime() - at) / DAY_MS;
    const best = candidates
      .filter(
        (t) =>
          !t.transferJson &&
          countsAsSpending(t.category) &&
          !SKIP_TRIPS.includes(t.tripId ?? "") &&
          distance(t.date) <= WINDOW_DAYS
      )
      .sort(
        (a, b) =>
          distance(a.date) - distance(b.date) || (b.totalAmountCents ?? 0) - (a.totalAmountCents ?? 0)
      )[0];
    return best ? [{ yearsAgo, entry: best }] : [];
  });
  if (picked.length === 0) return [];

  const attachments = await prisma.attachment.findMany({
    where: { transactionId: { in: picked.map((p) => p.entry.id) } },
    orderBy: { id: "asc" },
  });

  return picked.map(({ yearsAgo, entry }) => {
    const { payers, shares } = resolveSplit({
      totalAmountCents: entry.totalAmountCents,
      payers: entry.payersJson as Split | null,
      shares: entry.sharesJson as Split | null,
      lines: entry.lines,
    });
    return {
      id: entry.id,
      item: entry.item,
      date: entry.date.toISOString().split("T")[0],
      yearsAgo,
      people: [...new Set([...shares, ...payers].map((s) => s.userId))].sort((a, b) => a - b),
      tripSlug: entry.tripId,
      tripName: entry.tripId ? (getTripBySlug(entry.tripId)?.name ?? null) : null,
      photoUrl:
        attachments.find((a) => a.transactionId === entry.id && IMAGE.test(a.fileName))?.fileUrl ?? null,
    };
  });
}
