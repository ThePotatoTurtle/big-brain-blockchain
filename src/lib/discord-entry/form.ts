import { getUserById, USERS } from "@/lib/users";
import { centsToDisplay, centsToInputValue, dollarsToCents, evenShares } from "@/lib/utils";
import { validLedgerDate } from "@/lib/transaction-filters";
import { SPEAKER_REF, type VoiceParsedEntry } from "@/lib/voice/schema";
import type { PossibleDuplicate } from "@/lib/duplicates";

export type Draft = {
  creator?: number;
  date: string;
  item: string;
  amount: string;
  payer: number;
  people: number[];
  notes: string;
  warning?: string;
  duplicate?: PossibleDuplicate;
};

export function blank(date: string, payer = 0): Draft {
  return { date, payer, item: "", amount: "", people: [], notes: "" };
}

const itemLimit = 100;
const noteLimit = 350;
export function modal(key: string, d: Draft) {
  function text(custom_id: string, label: string, value: string, max_length: number, placeholder: string) {
    const notes = custom_id === "notes";
    return { type: 18, label, component: {
      type: 4, custom_id, style: notes ? 2 : 1, required: !notes,
      max_length, placeholder, ...(value && { value }),
    } };
  }
  function select(custom_id: string, label: string, selected: number[], multi = false) {
    const options = USERS.map(u => ({ label: u.name as string, value: String(u.id), default: selected.includes(u.id) }));
    if (multi) options.unshift({ label: "Everyone", value: "all", default: false });
    return { type: 18, label, component: {
      type: 3, custom_id, options, max_values: multi ? options.length : 1,
      placeholder: multi ? "Choose everyone or individual names" : "Choose one person",
    } };
  }
  return { type: 9, data: {
    title: "Main expense · " + d.date, custom_id: "form:" + key,
    components: [
      text("item", "Item", d.item, itemLimit, "Matsuyama Sushi"),
      text("amount", "Total (CAD)", d.amount, 20, "126.50"),
      select("payer", "Paid by", [d.payer]),
      select("people", "Split equally between", d.people, true),
      text("notes", "Notes (optional)", d.notes, noteLimit, "Extra details"),
    ],
  } };
}

export type Field = { component: { custom_id: string; value?: string; values?: string[] } };

export function fromForm(date: string, fields: Field[], creator?: number): Draft {
  const values = new Map(fields.map(({ component: c }) => [c.custom_id, c]));
  const people = values.get("people")?.values ?? [];
  return {
    date,
    ...(creator && { creator }),
    item: values.get("item")?.value?.trim() ?? "",
    amount: values.get("amount")?.value?.trim() ?? "",
    notes: values.get("notes")?.value?.trim() ?? "",
    payer: Number(values.get("payer")?.values?.[0] ?? 0),
    people: people.includes("all") ? USERS.map(u => u.id) : people.map(Number),
    ...(people.includes("all") && people.length > 1 && { warning: "Everyone was selected. All seven people are included." }),
  };
}

export function fromText(p: VoiceParsedEntry & { requiresWeb?: boolean }, creator?: number): Draft | null {
  if (p.requiresWeb) return null;
  if (p.entryType !== "expense" || p.mode !== "standard" || p.multipleEntriesDetected ||
      p.payers.length > 1 || p.splitMode === "explicit" || p.pretaxAmounts.length ||
      p.shares.some(s => s.amount !== null) || !validLedgerDate(p.date) ||
      (p.item?.length ?? 0) > itemLimit || (p.notes?.length ?? 0) > noteLimit ||
      (p.totalAmount !== null && (p.totalAmount <= 0 ||
        Math.abs(dollarsToCents(p.totalAmount) / 100 - p.totalAmount) > 1e-8))) return null;
  const draft: Draft = {
    date: p.date,
    item: p.item?.trim() ?? "",
    amount: p.totalAmount === null ? "" : centsToInputValue(dollarsToCents(p.totalAmount)),
    payer: p.payers[0]?.userId ?? SPEAKER_REF,
    people: p.shares.map(s => s.userId),
    notes: p.notes?.trim() ?? "",
    ...(p.warnings.length && { warning: p.warnings.join(" ").slice(0, 180) }),
  };
  return creator ? identify(draft, creator) : draft;
}

export function needsSpeaker(d: Draft) {
  return d.payer === SPEAKER_REF || d.people.includes(SPEAKER_REF);
}

export function identify(d: Draft, creator: number): Draft {
  const resolve = (id: number) => id === SPEAKER_REF ? creator : id;
  return { ...d, creator, payer: resolve(d.payer), people: [...new Set(d.people.map(resolve))] };
}

export function expense(d: Draft) {
  if (!d.item || d.item.length > itemLimit || d.notes.length > noteLimit || !validLedgerDate(d.date))
    return "Check the item and notes.";
  const amount = d.amount.replace(/^\$\s*/, "");
  const totalAmountCents = dollarsToCents(amount);
  if (!/^(?:\d+|\d*[.,]\d{1,2}|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?)$/.test(amount)
      || totalAmountCents <= 0 || totalAmountCents > 2_147_483_647)
    return "Enter a positive CAD amount, e.g. 126.50.";
  if (!getUserById(d.payer) || !d.people.length || d.people.some(id => !getUserById(id))
      || new Set(d.people).size !== d.people.length) return "Choose the payer and everyone sharing the bill.";
  const split = evenShares(totalAmountCents, d.people, d.payer);
  return {
    type: "expense" as const, date: d.date, createdById: d.creator ?? d.payer, item: d.item, totalAmountCents,
    ...(d.notes && { notes: d.notes }),
    payers: [{ userId: d.payer, amountCents: totalAmountCents }],
    shares: Array.from(split, ([userId, amountCents]) => ({ userId, amountCents })),
  };
}

function plain(value: string) {
  return value.replace(/[\r\n]+/g, " ").replace(/([\\*_~`|<>[\]])/g, "\\$1");
}

export function preview(key: string, d: Draft) {
  const button = (action: string, label: string, style: number) =>
    ({ type: 2, custom_id: action + ":" + key, label, style });
  if (needsSpeaker(d)) {
    return { content: "Who are you for this expense?", components: [
      { type: 1, components: [{
        type: 3, custom_id: "speaker:" + key, placeholder: "Choose your name",
        options: USERS.map(u => ({ label: u.name, value: String(u.id) })),
      }] },
      { type: 1, components: [button("cancel", "Cancel", 2)] },
    ] };
  }
  const body = expense(d);
  const match = d.duplicate;
  const lines = [
    "**" + (plain(d.item) || "Expense") + "** · " + d.date,
    typeof body === "string" ? body :
      "**" + centsToDisplay(body.totalAmountCents) + " CAD** paid by " + getUserById(d.payer)?.name +
      "\n\n" + body.shares.map(s => getUserById(s.userId)?.name + " · " + centsToDisplay(s.amountCents)).join("\n"),
    d.notes && "\n" + plain(d.notes),
    d.warning && "\n⚠ " + plain(d.warning),
    match && "\n**Possible duplicate** · #" + match.id + " " + plain(match.item.slice(0, 70)) +
      " · " + match.amount + " · " + match.date + " · " + match.payer,
    "\n-# Main ledger · Expires in 15 minutes",
  ];
  return { content: lines.filter(Boolean).join("\n"), components: [{ type: 1, components: [
    ...(typeof body === "string" ? [] : [match ? button("override", "Save anyway", 4) : button("save", "Confirm", 3)]),
    button("edit", "Edit", 2), button("cancel", "Cancel", 2),
  ] }] };
}
