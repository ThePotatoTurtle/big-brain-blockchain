import type { Prisma } from "@/generated/prisma/client";

export class TripClosed extends Error {
  constructor() {
    super("This trip is locked (balances were transferred to the main ledger)");
  }
}

/** All trip writes take this row lock before touching entries. The no-op
 * update also locks a trip that had no metadata until this transaction.
 * Read balances afterwards, under PostgreSQL's default READ COMMITTED. */
export async function lockOpenTrip(tx: Prisma.TransactionClient, slug: string | null | undefined) {
  if (slug == null) return;
  const [meta] = await tx.$queryRaw<{ transferredAt: Date | null }[]>`
    INSERT INTO "TripMeta" ("slug") VALUES (${slug})
    ON CONFLICT ("slug") DO UPDATE SET "slug" = EXCLUDED."slug"
    RETURNING "transferredAt"
  `;
  if (meta.transferredAt) throw new TripClosed();
}
