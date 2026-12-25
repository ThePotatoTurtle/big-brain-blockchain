import "dotenv/config";
import { prisma } from "../src/lib/db";
import { computeExpenseLines } from "../src/lib/transactions";
import { getUserById } from "../src/lib/users";
import { todayString } from "../src/lib/utils";

/**
 * npm run ledger-check
 *
 * Reads every entry and checks the books. Never writes anything. Exits
 * non-zero if a problem would make a balance wrong; notes are worth a look
 * but don't affect any balance.
 */

type Split = { userId: number; amountCents: number }[];

async function main() {
  const transactions = await prisma.transaction.findMany({ include: { lines: true }, orderBy: { id: "asc" } });
  const problems: string[] = [];
  const notes: string[] = [];
  const today = todayString();
  const sum = (split: Split) => split.reduce((s, x) => s + x.amountCents, 0);

  const batches = new Map<string, number>();
  for (const t of transactions) {
    const date = t.date.toISOString().split("T")[0];
    const where = `#${t.id} "${t.item}" (${date}${t.tripId ? `, ${t.tripId}` : ""})`;
    const total = t.totalAmountCents;
    const net = t.lines.reduce((s, l) => s + l.amount, 0);

    if (net !== 0) problems.push(`${where}: lines add up to ${net}, not 0`);
    if (t.lines.some((l) => !getUserById(l.userId))) problems.push(`${where}: a line belongs to nobody on the roster`);
    if (new Set(t.lines.map((l) => l.userId)).size !== t.lines.length) {
      problems.push(`${where}: someone has two lines`);
    }
    if (t.conversionBatchId) batches.set(t.conversionBatchId, (batches.get(t.conversionBatchId) ?? 0) + 1);

    const payers = t.payersJson as Split | null;
    const shares = t.sharesJson as Split | null;
    if (t.type === "expense" && payers && shares && !t.conversionBatchId && !t.transferJson) {
      if (sum(payers) !== total) problems.push(`${where}: payers add up to ${sum(payers)}, total is ${total}`);
      if (sum(shares) !== total) problems.push(`${where}: shares add up to ${sum(shares)}, total is ${total}`);
      const expected = new Map(computeExpenseLines(payers, shares).map((l) => [l.userId, l.amount]));
      const actual = new Map(t.lines.map((l) => [l.userId, l.amount]));
      const same = expected.size === actual.size && [...expected].every(([id, v]) => actual.get(id) === v);
      if (!same) problems.push(`${where}: lines don't match the stored payers and shares`);
    }
    if (t.type === "settlement" && (t.lines.length !== 2 || t.lines.every((l) => Math.abs(l.amount) !== total))) {
      problems.push(`${where}: settlement lines don't match its amount`);
    }

    const moved = t.lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0);
    if (t.type === "expense" && !t.transferJson && !t.conversionBatchId && total !== null && moved > Math.abs(total)) {
      notes.push(`${where}: moved ${moved} between people but the total says ${total}`);
    }
    if (total === null) notes.push(`${where}: no total recorded`);
    if (date > today) notes.push(`${where}: dated in the future`);
  }
  for (const [id, count] of batches) {
    if (count !== 2) problems.push(`Currency conversion ${id} has ${count} entries, expected 2`);
  }

  // Like the duplicate warning, but stricter: the same people must be involved
  const people = (t: (typeof transactions)[number]) =>
    t.lines.map((l) => `${l.userId}:${l.amount}`).sort().join();
  const main = transactions.filter((t) => !t.tripId && !t.transferJson && t.type === "expense");
  for (let i = 0; i < main.length; i++) {
    for (const b of main.slice(i + 1)) {
      const a = main[i];
      const apart = Math.abs(a.date.getTime() - b.date.getTime()) / 86_400_000;
      if (apart > 1 || a.totalAmountCents !== b.totalAmountCents) continue;
      if (a.item.trim().toLowerCase() !== b.item.trim().toLowerCase() || people(a) !== people(b)) continue;
      notes.push(`#${a.id} and #${b.id} "${a.item}": same item and total, ${apart} day(s) apart. Entered twice?`);
    }
  }

  console.log(`Checked ${transactions.length} entries.`);
  console.log(problems.length ? `\n${problems.length} problem(s):` : "No problems: every entry balances.");
  for (const p of problems) console.log(`  ${p}`);
  if (notes.length) console.log(`\n${notes.length} worth a look:`);
  for (const n of notes) console.log(`  ${n}`);
  await prisma.$disconnect();
  process.exit(problems.length ? 1 : 0);
}

main();
