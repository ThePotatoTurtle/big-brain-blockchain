import { Prisma } from "@/generated/prisma/client";

/** Trip closures use the expense type too, but are never ordinary purchases. */
export const MAIN_EXPENSE = {
  type: "expense",
  tripId: null,
  transferJson: { equals: Prisma.AnyNull },
} as const;
