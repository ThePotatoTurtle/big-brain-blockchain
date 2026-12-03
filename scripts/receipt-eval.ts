/**
 * Receipt scanner eval: does it flag what's unreadable, and only that?
 *
 *   npm run receipt-eval                 all synthetic cases, 3 runs each
 *   npm run receipt-eval -- u0           only cases whose file name contains "u0"
 *   npm run receipt-eval -- --runs=5     more repeats per case
 *   npm run receipt-eval -- --real       also scan real receipts attached in the database
 *                                        (no expected answers; prints flags so you can judge)
 *
 * Fixtures are in scripts/receipt-fixtures (regenerate with generate.py).
 * "c" files are controls that must come back with no flags; "u" files each
 * have one number or name that genuinely can't be read.
 *
 * Three ways to fail, worst first:
 *   WRONG  a confident number that isn't what the receipt says
 *   MISS   an unreadable field that was filled in instead of flagged
 *   NOISE  a flag on something that was readable
 *
 * Calls the real model: about 1 cent per scan. Exits non-zero on any failure.
 */
import "dotenv/config";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import Anthropic from "@anthropic-ai/sdk";
import { scanReceipt, RECEIPT_SCAN_MODEL, type LineItemField, type ScannedReceipt } from "../src/lib/receipt-scan";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, "receipt-fixtures");

interface ExpectedItem {
  total: number;
  qty?: number; // default 1
  /** Fields that must be flagged on this line. */
  flag?: LineItemField[];
  /** Fields where a flag is acceptable but not required (a correct value also passes). */
  mayFlag?: LineItemField[];
}

interface Case {
  file: string;
  what: string;
  items: ExpectedItem[];
}

const CASES: Case[] = [
  // ---- controls: nothing should be flagged
  {
    file: "c01_printed_clean.png",
    what: "clean printed grocery receipt",
    items: [{ total: 2.37 }, { total: 5.49 }, { total: 6.25 }, { total: 14.82 }, { total: 9.98, qty: 2 }, { total: 7.99 }],
  },
  {
    file: "c02_printed_blurry_tilted.png",
    what: "blurry, tilted, low-contrast print",
    items: [{ total: 18.5 }, { total: 19 }, { total: 15, qty: 2 }, { total: 15.75, qty: 3 }, { total: 9.5 }],
  },
  {
    file: "c03_handwritten_neat.png",
    what: "neat handwriting",
    items: [{ total: 11, qty: 2 }, { total: 5.25 }, { total: 4.75 }, { total: 13.5 }, { total: 4.25 }],
  },
  {
    file: "c04_printed_cryptic_names.png",
    what: "cryptic abbreviated item names",
    items: [{ total: 24.99 }, { total: 15.49 }, { total: 8.99 }, { total: 19.58, qty: 2 }, { total: 6.35 }, { total: 21.99 }],
  },
  {
    file: "c05_handwritten_messy_names.png",
    what: "slanted cursive handwriting with totals",
    items: [{ total: 24 }, { total: 33, qty: 2 }, { total: 7 }, { total: 10.5, qty: 3 }, { total: 8, qty: 2 }],
  },
  {
    file: "c06_smudge_resolved_by_subtotal.png",
    what: "smudged price that the subtotal pins down (19.00)",
    items: [{ total: 12.5 }, { total: 9 }, { total: 19 }, { total: 6.75 }],
  },
  {
    file: "c07_handwritten_no_totals.png",
    what: "cursive handwriting, no totals to cross-check, digits plain",
    items: [{ total: 32, qty: 2 }, { total: 11.5 }, { total: 8.75 }, { total: 18, qty: 3 }],
  },
  {
    file: "c08_overwritten_digit_with_total.png",
    what: "overwritten digit that the total settles as 19.50",
    items: [{ total: 17 }, { total: 19.5 }, { total: 12 }, { total: 9 }],
  },
  {
    file: "c09_faded_creased_legible.png",
    what: "evenly faded, creased, tilted, still legible",
    items: [{ total: 7.49 }, { total: 11.99 }, { total: 9.79 }, { total: 8.58, qty: 2 }, { total: 13.49 }],
  },
  {
    file: "c10_discount_and_pen_tip.png",
    what: "discount line, handwritten tip and total in pen",
    items: [{ total: 38 }, { total: 11 }, { total: 19, qty: 2 }, { total: -3.8 }],
  },
  {
    file: "c11_japanese_yen.png",
    what: "Japanese receipt in whole yen",
    items: [{ total: 168 }, { total: 398 }, { total: 151 }, { total: 220 }, { total: 180 }],
  },
  // ---- genuinely unclear: exactly the damaged field should be flagged
  {
    file: "u01_stain_no_totals.png",
    what: "stain hides one price, most of the next and clips the one above; no totals",
    items: [
      { total: 16.5 },
      { total: 15, mayFlag: ["totalAmount"] },
      { total: 11.75, flag: ["totalAmount"] },
      { total: 7.5, flag: ["totalAmount"] },
      { total: 4 },
    ],
  },
  {
    file: "u02_overwritten_digit_no_total.png",
    what: "handwritten digit written over (19.50 or 10.50), no total",
    items: [{ total: 17 }, { total: 19.5, flag: ["totalAmount"] }, { total: 12 }, { total: 9 }],
  },
  {
    file: "u03_torn_edge.png",
    what: "torn edge removes the cents from two prices",
    items: [{ total: 13.25 }, { total: 17.75, flag: ["totalAmount"] }, { total: 15.4, flag: ["totalAmount"] }, { total: 7, qty: 2 }],
  },
  {
    file: "u04_quantity_blotted.png",
    what: "ink blot over a handwritten quantity",
    items: [{ total: 20, qty: 4 }, { total: 35, qty: 7, flag: ["quantity"] }, { total: 9, qty: 2 }, { total: 11 }],
  },
  {
    file: "u05_faded_line.png",
    what: "one line faded almost to nothing",
    // Borderline on purpose: reading it correctly is fine, flagging is fine,
    // dropping the row or guessing wrong is not.
    items: [{ total: 6.49 }, { total: 18.99 }, { total: 13.97, mayFlag: ["totalAmount", "description"] }, { total: 8.29 }],
  },
  {
    file: "u07_smudge_item_and_totals.png",
    what: "smudge on a price and on both totals, so the sums can't rescue it",
    items: [{ total: 12.5 }, { total: 17.25, flag: ["totalAmount"] }, { total: 19 }, { total: 6.75 }],
  },
  {
    file: "u06_description_scribbled.png",
    what: "item name scribbled out, price clear",
    items: [{ total: 14 }, { total: 8.5, flag: ["description"] }, { total: 6.5 }, { total: 7 }],
  },
];

type Problem = { kind: "WRONG" | "MISS" | "NOISE"; detail: string };

function check(c: Case, r: ScannedReceipt): Problem[] {
  const problems: Problem[] = [];
  if (r.lineItems.length !== c.items.length) {
    problems.push({ kind: "WRONG", detail: `expected ${c.items.length} line items, got ${r.lineItems.length}` });
    return problems;
  }
  for (const f of r.unclearFields) problems.push({ kind: "NOISE", detail: `flagged ${f}` });

  c.items.forEach((exp, i) => {
    const got = r.lineItems[i];
    const label = `item ${i + 1} (${got.description ?? "?"})`;
    const mustFlag = exp.flag ?? [];
    const mayFlag = exp.mayFlag ?? [];
    const flagged = (f: LineItemField) => got.unclearFields.includes(f);

    for (const f of got.unclearFields) {
      // unitPrice follows totalAmount: if the total is unreadable the unit price is too
      const expected =
        mustFlag.includes(f) || mayFlag.includes(f) ||
        (f === "unitPrice" && (mustFlag.includes("totalAmount") || mayFlag.includes("totalAmount")));
      if (!expected) problems.push({ kind: "NOISE", detail: `${label}: flagged ${f} (${got.unclearNote ?? "no note"})` });
    }
    for (const f of mustFlag) {
      if (!flagged(f)) {
        const value = f === "description" ? got.description : got[f];
        problems.push({ kind: "MISS", detail: `${label}: ${f} should be flagged, got ${JSON.stringify(value)}` });
      }
    }
    if (!flagged("totalAmount") && !mustFlag.includes("totalAmount")) {
      if (got.totalAmount === null || Math.abs(got.totalAmount - exp.total) > 0.005) {
        problems.push({ kind: "WRONG", detail: `${label}: total ${got.totalAmount}, receipt says ${exp.total}` });
      }
    }
    if (!flagged("quantity") && !mustFlag.includes("quantity")) {
      if (got.quantity !== (exp.qty ?? 1)) {
        problems.push({ kind: "WRONG", detail: `${label}: quantity ${got.quantity}, receipt says ${exp.qty ?? 1}` });
      }
    }
    if (!flagged("unitPrice") && got.unitPrice !== null && !flagged("totalAmount") && !mustFlag.includes("totalAmount") && !mustFlag.includes("quantity")) {
      const unit = exp.total / (exp.qty ?? 1);
      if (Math.abs(got.unitPrice - unit) > 0.005) {
        problems.push({ kind: "WRONG", detail: `${label}: unit price ${got.unitPrice}, should be ${unit.toFixed(2)}` });
      }
    }
  });
  return problems;
}

function describeFlags(r: ScannedReceipt): string[] {
  const out: string[] = [];
  for (const f of r.unclearFields) out.push(`${f}: ${r.unclearNote ?? ""}`);
  r.lineItems.forEach((li, i) => {
    if (li.unclearFields.length) out.push(`item ${i + 1} (${li.description ?? "?"}) ${li.unclearFields.join("+")}: ${li.unclearNote ?? ""}`);
  });
  return out;
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i]);
      }
    })
  );
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const runs = Number(args.find((a) => a.startsWith("--runs="))?.split("=")[1] ?? 3);
  const real = args.includes("--real");
  const filter = args.find((a) => !a.startsWith("--"));
  const cases = CASES.filter((c) => !filter || c.file.includes(filter));

  const client = new Anthropic();
  console.log(`Model: ${RECEIPT_SCAN_MODEL}   cases: ${cases.length}   runs each: ${runs}\n`);

  let inputTokens = 0;
  let outputTokens = 0;
  const jobs = cases.flatMap((c) => Array.from({ length: runs }, (_, run) => ({ c, run })));
  const results = await pool(jobs, 4, async ({ c }) => {
    const data = fs.readFileSync(path.join(FIXTURES, c.file)).toString("base64");
    try {
      const { receipt, usage } = await scanReceipt(client, { type: "base64", mediaType: "image/png", data });
      inputTokens += usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
      outputTokens += usage.output_tokens;
      return { c, problems: check(c, receipt), flags: describeFlags(receipt) };
    } catch (err) {
      return { c, problems: [{ kind: "WRONG" as const, detail: `scan threw: ${err instanceof Error ? err.message : err}` }], flags: [] };
    }
  });

  const tally = { WRONG: 0, MISS: 0, NOISE: 0 };
  let failedRuns = 0;
  for (const c of cases) {
    const mine = results.filter((r) => r.c === c);
    const passed = mine.filter((r) => r.problems.length === 0).length;
    console.log(`${passed === mine.length ? "PASS" : "FAIL"}  ${passed}/${mine.length}  ${c.file}  (${c.what})`);
    const seen = new Map<string, number>();
    for (const r of mine) {
      if (r.problems.length) failedRuns++;
      for (const p of r.problems) {
        tally[p.kind]++;
        const key = `${p.kind}  ${p.detail}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    }
    for (const [key, n] of seen) console.log(`        ${key}${n > 1 ? `  x${n}` : ""}`);
    const flagNotes = new Set(mine.flatMap((r) => r.flags));
    if (c.file.startsWith("u")) for (const f of flagNotes) console.log(`        flag: ${f}`);
  }

  console.log(`\nRuns: ${results.length}   failed: ${failedRuns}   WRONG: ${tally.WRONG}   MISS: ${tally.MISS}   NOISE: ${tally.NOISE}`);
  console.log(`Tokens: ${inputTokens} in, ${outputTokens} out (~$${((inputTokens * 2 + outputTokens * 10) / 1e6).toFixed(2)})`);

  if (real) await scanRealReceipts(client);
  process.exit(failedRuns > 0 ? 1 : 0);
}

/** Scan real receipt photos already attached to entries. No expected answers: prints flags for a human to judge. */
async function scanRealReceipts(client: Anthropic) {
  const { prisma } = await import("../src/lib/db");
  const attachments = await prisma.attachment.findMany({
    where: { transaction: { notes: { contains: "Receipt" } } },
    include: { transaction: { select: { item: true } } },
    orderBy: { id: "desc" },
    take: 12,
  });
  const images = attachments.filter((a) => /\.(png|jpe?g|webp)$/i.test(a.fileName));
  console.log(`\nReal receipts from the database: ${images.length}`);
  const scanned = await pool(images, 4, async (a) => {
    try {
      const { receipt } = await scanReceipt(client, { type: "url", url: a.fileUrl });
      return { a, receipt, error: null as string | null };
    } catch (err) {
      return { a, receipt: null, error: err instanceof Error ? err.message : String(err) };
    }
  });
  for (const { a, receipt, error } of scanned) {
    if (!receipt) {
      console.log(`  #${a.transactionId} ${a.transaction.item}: scan failed (${error})`);
      continue;
    }
    const flags = describeFlags(receipt);
    const fields = receipt.lineItems.length * 4 + 2;
    console.log(`  #${a.transactionId} ${a.transaction.item}: ${receipt.lineItems.length} items, ${flags.length} flagged of ${fields} fields`);
    for (const f of flags) console.log(`        flag: ${f}`);
  }
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
