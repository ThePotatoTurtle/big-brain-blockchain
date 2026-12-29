import Anthropic from "@anthropic-ai/sdk";

/**
 * Receipt scanning: prompt, schema and the model call.
 *
 * Lives outside the API route so `npm run receipt-eval` exercises exactly what
 * production runs. The behaviour that matters most is in the system prompt:
 * anything the model can't read reliably comes back blank and flagged, so the
 * person fixes that one field instead of re-checking the whole receipt.
 */

export const RECEIPT_SCAN_MODEL = "claude-sonnet-5-6";

export type LineItemField = "description" | "quantity" | "unitPrice" | "totalAmount";
export type ReceiptField = "supplierName" | "date";

export interface ScannedLineItem {
  description: string | null;
  quantity: number | null;
  unitPrice: number | null;
  totalAmount: number | null;
  /** Fields left blank because they couldn't be read reliably. */
  unclearFields: LineItemField[];
  /** Short hint for the person, e.g. "price is 19.50 or 10.50". */
  unclearNote: string | null;
}

export interface ScannedReceipt {
  supplierName: string | null;
  date: string | null;
  totalAmount: number | null;
  tip: number | null;
  totalTax: number | null;
  totalNet: number | null;
  unclearFields: ReceiptField[];
  unclearNote: string | null;
  lineItems: ScannedLineItem[];
}

export const RECEIPT_SYSTEM_PROMPT = `You read receipt photos for an app that friends use to split bills. Your output pre-fills a form: each line item becomes a row that someone assigns to the people who ordered it. The person skims the form but does not re-check every number against the photo, so the form has to be honest about what you could and could not read.

# The trade-off you are managing

Two mistakes are possible and they are not equally bad.

A wrong number that looks confident is the worst outcome. Nobody re-checks it, and someone ends up paying the wrong amount.

A field left blank costs the person a few seconds to type it in. That is cheap, but not free: if you leave blanks on things that were perfectly readable, people learn that the flags are noise and stop looking at them. Then the one flag that mattered gets ignored too.

So: flag what a careful person would genuinely want to double-check against the paper, and nothing else. Most receipts, including blurry, tilted, crumpled or handwritten ones, should come back with no flags at all.

# How to mark something as unclear

Every line item has an \`unclearFields\` list, and the receipt has one for the store name and date. To flag a field: set its value to null, add the field's name to the matching \`unclearFields\` list, and write a short \`unclearNote\` saying what the candidates are ("price is 19.50 or 10.50", "quantity is 1 or 7", "price is torn off"). The app leaves that field blank and shows your note.

A value that simply is not on the receipt is different. No tip line, no unit price printed, no date anywhere: that is null with nothing in \`unclearFields\`. Unclear means "it is there but I cannot read it reliably", not "it is absent".

# Numbers: prices, quantities, totals

These are what people get charged for, so hold them to a high bar.

Before flagging a number, try to settle it with the receipt's own arithmetic. Quantity times unit price gives the line total. Line totals add up to the subtotal. Subtotal plus tax (and tip, if shown) gives the total. If a digit could be a 9 or a 0 on its own, but only one of them makes the items add up to the printed subtotal, the arithmetic has confirmed it: fill it in and do not flag it. This check is the main thing that keeps flags rare, so actually do the sums.

Flag a number when you still cannot pin it down after that. Typical cases:
- A digit with two plausible readings (0/6/9, 1/7, 3/8, 4/9, 5/6 in handwriting; a digit that was written over) and no total to check it against, or totals that fit both readings.
- A stain, fold, tear, glare spot or cut-off edge hiding part of a number.
- Print so faded that you would be guessing.
- A decimal point you cannot place.
- Arithmetic that contradicts what you read, where you cannot tell which number is the misread one. Flag the one you are less sure of.

Do not flag a number just because the photo is imperfect. Slight blur, skew, low contrast, dot-matrix print or neat handwriting that you can read is fine. If you read it and you would bet on it, fill it in.

If a line shows no quantity, the quantity is 1. That is not unclear. If only a line total is printed, leave the unit price null. That is not unclear either. If one of quantity, unit price and line total is hidden but the other two are clear, work it out and fill it in.

# Names: item descriptions and the store name

These matter much less. They only need to be good enough for someone to recognise what the line was. Give your best reading and move on: abbreviations as printed ("CHKN TIKA MSL"), a guessed spelling, a partial word, another language or script are all fine and are never a reason to flag.

Flag a description only when you cannot tell what the item is at all, so the person could not match the row to anything they ordered (for example the name is completely covered or scribbled out). Even then, keep the row and its price.

Flag the store name or date only if it is on the receipt but illegible. If the date's day/month order is ambiguous, use the country, currency or language on the receipt to decide rather than flagging it.

# Format

All prices are plain numbers in the receipt's currency (12.50, not "$12.50"). Dates are YYYY-MM-DD. Extract every purchased line item. Discounts shown as their own line are line items with a negative total. Do not include subtotal, tax, tip, total, payment or change lines as items.`;

const LINE_ITEM_FIELDS: LineItemField[] = ["description", "quantity", "unitPrice", "totalAmount"];
const RECEIPT_FIELDS: ReceiptField[] = ["supplierName", "date"];

export const RECEIPT_JSON_SCHEMA = {
  type: "object" as const,
  additionalProperties: false,
  required: [
    "supplierName",
    "date",
    "totalAmount",
    "tip",
    "totalTax",
    "totalNet",
    "unclearFields",
    "unclearNote",
    "lineItems",
  ],
  properties: {
    supplierName: { type: ["string", "null"], description: "Restaurant or store name" },
    date: { type: ["string", "null"], description: "YYYY-MM-DD" },
    totalAmount: { type: ["number", "null"], description: "Final total paid" },
    tip: { type: ["number", "null"] },
    totalTax: { type: ["number", "null"] },
    totalNet: { type: ["number", "null"], description: "Subtotal before tax" },
    unclearFields: {
      type: "array",
      description: "Receipt-level fields that are present but could not be read reliably",
      items: { type: "string", enum: RECEIPT_FIELDS },
    },
    unclearNote: { type: ["string", "null"] },
    lineItems: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "quantity", "unitPrice", "totalAmount", "unclearFields", "unclearNote"],
        properties: {
          description: { type: ["string", "null"] },
          quantity: { type: ["number", "null"] },
          unitPrice: { type: ["number", "null"] },
          totalAmount: { type: ["number", "null"] },
          unclearFields: {
            type: "array",
            description: "Fields on this line that are present but could not be read reliably",
            items: { type: "string", enum: LINE_ITEM_FIELDS },
          },
          unclearNote: { type: ["string", "null"] },
        },
      },
    },
  },
};

export type ReceiptImage =
  | { type: "base64"; mediaType: string; data: string }
  | { type: "url"; url: string };

/** Notes are shown to the person as-is, so drop stray invisible characters and keep them short. */
function cleanNote(note: string | null | undefined): string | null {
  const cleaned = (note ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().slice(0, 160);
  return cleaned || null;
}

/**
 * Make the "flagged means blank" contract hold regardless of what the model
 * returned: a flagged field never carries a value, and an unflagged line with
 * no quantity is a quantity of 1.
 */
export function normalizeReceipt(parsed: ScannedReceipt): ScannedReceipt {
  const unclearFields = (parsed.unclearFields ?? []).filter((f) => RECEIPT_FIELDS.includes(f));
  return {
    supplierName: unclearFields.includes("supplierName") ? null : (parsed.supplierName ?? null),
    date: unclearFields.includes("date") ? null : (parsed.date ?? null),
    totalAmount: parsed.totalAmount ?? null,
    tip: parsed.tip ?? null,
    totalTax: parsed.totalTax ?? null,
    totalNet: parsed.totalNet ?? null,
    unclearFields,
    unclearNote: unclearFields.length > 0 ? cleanNote(parsed.unclearNote) : null,
    lineItems: (parsed.lineItems ?? []).map((li) => {
      const unclear = Array.from(new Set(li.unclearFields ?? [])).filter((f) =>
        LINE_ITEM_FIELDS.includes(f)
      );
      const has = (f: LineItemField) => unclear.includes(f);
      return {
        description: has("description") ? null : (li.description ?? "Item"),
        quantity: has("quantity") ? null : (li.quantity ?? 1),
        unitPrice: has("unitPrice") ? null : (li.unitPrice ?? null),
        totalAmount: has("totalAmount") ? null : (li.totalAmount ?? null),
        unclearFields: unclear,
        unclearNote: unclear.length > 0 ? cleanNote(li.unclearNote) : null,
      };
    }),
  };
}

export class ReceiptUnreadableError extends Error {}

/** Run one receipt image through the model. Throws ReceiptUnreadableError on a refusal or empty reply. */
export async function scanReceipt(
  client: Anthropic,
  image: ReceiptImage
): Promise<{ receipt: ScannedReceipt; usage: Anthropic.Usage }> {
  const message = await client.messages.create({
    model: RECEIPT_SCAN_MODEL,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: RECEIPT_JSON_SCHEMA },
    },
    system: [{ type: "text", text: RECEIPT_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source:
              image.type === "url"
                ? { type: "url", url: image.url }
                : {
                    type: "base64",
                    media_type: image.mediaType as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
                    data: image.data,
                  },
          },
          { type: "text", text: "Extract this receipt." },
        ],
      },
    ],
  });

  if (message.stop_reason !== "end_turn") throw new ReceiptUnreadableError("Could not read this receipt");

  const textBlock = message.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") throw new ReceiptUnreadableError("Could not parse receipt");

  return { receipt: normalizeReceipt(JSON.parse(textBlock.text) as ScannedReceipt), usage: message.usage };
}
