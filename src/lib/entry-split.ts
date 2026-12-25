import { splitEvenly } from "@/lib/utils";

export type Split = { userId: number; amountCents: number }[];

/**
 * Who paid what and whose share was what, for any expense. Entries store both
 * nowadays; older ones only have net ledger lines, so there it is worked back
 * from those: whoever came out ahead paid, and whatever the others don't owe
 * was the payers' own share. Saving the result again gives the same ledger
 * lines. (A few old entries, such as poker nights, moved more money than the
 * total they recorded; for those the lines win.)
 */
export function resolveSplit(entry: {
  totalAmountCents: number | null;
  payers?: Split | null;
  shares?: Split | null;
  lines: { userId: number; amount: number }[];
}): { payers: Split; shares: Split } {
  if (entry.payers?.length && entry.shares?.length) {
    return { payers: entry.payers, shares: entry.shares };
  }

  const total = entry.totalAmountCents ?? 0;
  // A rebate is an expense with every sign flipped: work it out as one, flip back
  const sign = total < 0 ? -1 : 1;
  const lines = entry.lines.map((l) => ({ userId: l.userId, net: l.amount * sign }));
  const ahead = lines.filter((l) => l.net > 0);
  const behind = lines.filter((l) => l.net < 0);
  const owedByOthers = behind.reduce((sum, l) => sum - l.net, 0);
  const magnitude = Math.max(Math.abs(total), owedByOthers);

  const own = splitEvenly(magnitude - owedByOthers, ahead.length);
  return {
    payers: ahead.map((l, i) => ({ userId: l.userId, amountCents: sign * (l.net + own[i]) })),
    shares: [
      ...ahead.map((l, i) => ({ userId: l.userId, amountCents: sign * own[i] })),
      ...behind.map((l) => ({ userId: l.userId, amountCents: sign * -l.net })),
    ].filter((s) => s.amountCents !== 0),
  };
}
