import assert from "node:assert/strict";
import test from "node:test";
import { dollarsToCents, evenShares, evaluateExpression, splitEvenly } from "../src/lib/utils";
import { toMinorUnits } from "../src/lib/trips/types";
import { balancesAfter } from "../src/lib/settle-up";
import { changesBalances, settlementMethod } from "../src/lib/entry-prefill";

test("a bill shared only by its payers can still move money", () => {
  const payers = [{ userId: 1, amount: "70" }, { userId: 2, amount: "30" }];
  const shares = payers.map((p) => ({ ...p, included: true }));
  assert.equal(changesBalances(payers, shares, 10000), false);
  assert.equal(changesBalances(payers, shares.map((s) => ({ ...s, amount: "50" })), 10000), true);
});

test("main and trip amounts parse complete terms, including decimal commas", () => {
  for (const [input, cents] of [["12,50 + 8.99 - 3", 1849], ["-1,200.25+", -120025], [".50", 50]] as const) {
    assert.equal(dollarsToCents(input), cents);
    assert.equal(toMinorUnits(input, 2), cents);
  }
  assert.equal(toMinorUnits("1,250-50", 0), 1200);
  for (const input of ["1foo", "12..3", "12+-3", "10 5", "Infinity", "1,23,4"]) {
    assert.ok(Number.isNaN(evaluateExpression(input)));
    assert.equal(toMinorUnits(input, 0), 0);
    assert.equal(dollarsToCents(input), 0);
  }
});

test("refunds and payer previews preserve all cents regardless of input order", () => {
  assert.deepEqual(splitEvenly(-100, 3), [-34, -33, -33]);
  const people = [3, 1, 2].map((userId) => ({ userId, balanceCents: 0 }));
  for (let total = -101; total <= 101; total++) {
    const shares = evenShares(total, [1, 2, 3], 3);
    assert.equal([...shares.values()].reduce((a, b) => a + b), total);
    assert.equal(Math.abs(shares.get(3)!), Math.ceil(Math.abs(total) / 3));
    const preview = balancesAfter(people, 3, total);
    for (const [id, share] of shares) assert.equal(preview.get(id), (id === 3 ? total : 0) - share);
  }
});

test("editing or repeating a settlement retains a custom method without freezing the names", () => {
  const lines = [
    { userId: 1, userName: "Andy", amount: 100, color: "" },
    { userId: 2, userName: "Calvin", amount: -100, color: "" },
  ];
  assert.equal(settlementMethod({ item: "Andy paid Calvin", lines }), "Settlement");
  assert.equal(settlementMethod({ item: "Cash", lines }), "Cash");
});
