import { USERS, getUserById } from "@/lib/users";
import type { TransactionWithDetails } from "@/lib/types";
import { resolveSplit } from "@/lib/entry-split";

/** One CSV cell. Text that a spreadsheet would run as a formula is defused. */
function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Minor units as a plain number a spreadsheet can add up: 1250 -> "12.50", ¥1250 -> "1250". */
function amount(minor: number, currency: string | undefined): string {
  return currency === "JPY" ? String(minor) : (minor / 100).toFixed(2);
}

/**
 * Entries as CSV, one row each. The last columns are what the entry did to
 * each person's balance, so summing a column gives that person's balance.
 */
export function toCsv(transactions: TransactionWithDetails[]): string {
  const header = [
    "ID", "Date", "Type", "Item", "Total", "Currency", "Category", "Paid by",
    ...USERS.map((u) => u.name),
    "Notes",
  ];
  const rows = transactions.map((t) => {
    const payers =
      t.type === "settlement"
        ? t.lines.filter((l) => l.amount > 0).map((l) => l.userId)
        : resolveSplit(t).payers.map((p) => p.userId);
    const net = new Map(t.lines.map((l) => [l.userId, l.amount]));
    return [
      cell(t.id),
      cell(t.date),
      cell(t.transfer ? "trip transfer" : t.type),
      cell(t.item),
      t.totalAmountCents === null ? "" : amount(t.totalAmountCents, t.currency),
      cell(t.currency ?? "CAD"),
      cell(t.category),
      cell(t.transfer ? "" : payers.map((id) => getUserById(id)?.name ?? "?").join(" & ")),
      ...USERS.map((u) => (net.has(u.id) ? amount(net.get(u.id)!, t.currency) : "")),
      cell(t.notes),
    ].join(",");
  });
  // The BOM makes Excel read accents and Japanese correctly
  return "\uFEFF" + [header.join(","), ...rows].join("\r\n") + "\r\n";
}
