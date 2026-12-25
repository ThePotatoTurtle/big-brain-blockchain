import { splitEvenly } from "@/lib/utils";

export interface Transfer {
  fromUserId: number;
  toUserId: number;
  amountCents: number;
}

type BalanceLike = { userId: number; balanceCents: number };

/**
 * A short list of payments that brings everyone to zero: whoever owes the most
 * pays whoever is owed the most, repeatedly. Never more than (people - 1)
 * payments. Expects balances that add up to zero, which the ledger guarantees.
 */
export function settleUpPlan(balances: BalanceLike[]): Transfer[] {
  const left = balances.map((b) => ({ userId: b.userId, cents: b.balanceCents }));
  const plan: Transfer[] = [];
  for (;;) {
    left.sort((a, b) => a.cents - b.cents);
    const from = left[0];
    const to = left[left.length - 1];
    if (!from || from.cents >= 0 || to.cents <= 0) return plan;
    const amountCents = Math.min(-from.cents, to.cents);
    plan.push({ fromUserId: from.userId, toUserId: to.userId, amountCents });
    from.cents += amountCents;
    to.cents -= amountCents;
  }
}

/** Everyone at the table, furthest behind first. The first one should pay. */
export function payingOrder<T extends BalanceLike>(present: T[]): T[] {
  return [...present].sort((a, b) => a.balanceCents - b.balanceCents);
}

/**
 * Chance of being picked by the wheel, adding up to 1. The further behind the
 * best-off person at the table you are, the bigger your slice; the best-off
 * person keeps a small one, so nobody is ever completely safe. `from` and `to`
 * are where the slice sits on the wheel, as fractions of a full turn.
 */
export function wheelOdds(
  present: BalanceLike[]
): { userId: number; chance: number; from: number; to: number }[] {
  if (present.length === 0) return [];
  const best = Math.max(...present.map((b) => b.balanceCents));
  const worst = Math.min(...present.map((b) => b.balanceCents));
  const floor = Math.max((best - worst) * 0.1, 1);
  const weights = present.map((b) => best - b.balanceCents + floor);
  const sum = weights.reduce((a, b) => a + b, 0);
  let at = 0;
  return present.map((b, i) => {
    const from = at;
    at += weights[i] / sum;
    return { userId: b.userId, chance: weights[i] / sum, from, to: at };
  });
}

/** The wheel's odds as whole percents that still add up to 100. */
export function wholePercents(chances: number[]): number[] {
  const out = chances.map((c) => Math.floor(c * 100));
  const left = 100 - out.reduce((a, b) => a + b, 0);
  // The spare points go to whoever was rounded down the most
  chances
    .map((c, i) => ({ i, lost: c * 100 - out[i] }))
    .sort((a, b) => b.lost - a.lost)
    .slice(0, left)
    .forEach(({ i }) => out[i]++);
  return out;
}

/** Balances after `payerId` covers a bill split evenly among everyone present. */
export function balancesAfter(
  present: BalanceLike[],
  payerId: number,
  billCents: number
): Map<number, number> {
  // The payer goes first, so the odd cents land on them as in the entry form
  const order = [...present].sort(
    (a, b) => Number(b.userId === payerId) - Number(a.userId === payerId)
  );
  const shares = splitEvenly(billCents, order.length);
  return new Map(
    order.map((b, i) => [
      b.userId,
      b.balanceCents - shares[i] + (b.userId === payerId ? billCents : 0),
    ])
  );
}
