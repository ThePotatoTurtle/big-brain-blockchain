/**
 * Evaluate a simple math expression with + and -.
 * "12.50+8.99-3" -> 18.49
 * Trailing operators ignored: "10+" -> 10
 */
export function evaluateExpression(expr: string): number {
  const trimmed = expr.trim();
  if (!trimmed) return NaN;
  // Validate whole terms before conversion. parseFloat silently truncates
  // pasted text and amounts typed on a decimal-comma keypad.
  const tokens = trimmed.replace(/[+-]$/, "").split(/(?=[+-])/);
  let sum = 0;
  for (const token of tokens) {
    const body = token.replace(/^[+-]/, "").trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+|\d*,\d{1,2}|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/.test(body)) return NaN;
    const value = Number(/,\d{1,2}$/.test(body) ? body.replace(",", ".") : body.replaceAll(",", ""));
    sum += token.startsWith("-") ? -value : value;
  }
  return Number.isFinite(sum) ? sum : NaN;
}

/**
 * Convert a dollar amount (string or number) to integer cents.
 * Supports simple math: "12.50+8.99" -> 2149
 */
export function dollarsToCents(dollars: string | number): number {
  const num = typeof dollars === "string" ? evaluateExpression(dollars) : dollars;
  const cents = Math.round(num * 100);
  return Number.isSafeInteger(cents) ? cents : 0;
}

/**
 * Convert integer cents to formatted dollar string.
 * 1250 -> "$12.50", -500 -> "-$5.00", 0 -> "$0.00"
 */
export function centsToDisplay(cents: number): string {
  const abs = Math.abs(cents);
  const dollars = (abs / 100).toFixed(2);
  if (cents < 0) return `-$${dollars}`;
  return `$${dollars}`;
}

/**
 * Convert cents to a plain number for form inputs.
 * 1250 -> "12.50"
 */
export function centsToInputValue(cents: number): string {
  return (Math.abs(cents) / 100).toFixed(2);
}

/**
 * Split totalCents evenly among count people.
 * Returns array of count amounts that sum to exactly totalCents.
 * Remainder cents distributed one-by-one to first recipients.
 *
 * splitEvenly(1000, 3) => [334, 333, 333]
 * splitEvenly(100, 3)  => [34, 33, 33]
 */
export function splitEvenly(totalCents: number, count: number): number[] {
  if (count <= 0) return [];
  const base = Math.trunc(totalCents / count);
  const remainder = Math.abs(totalCents % count);
  return Array.from({ length: count }, (_, i) =>
    base + (i < remainder ? Math.sign(totalCents) : 0)
  );
}

/** Keep previews, prefilled splits and edits identical even when the people
 * arrive in balance order or spoken order. Give the first extra unit to the payer. */
export function evenShares(total: number, people: number[], payerId?: number) {
  const ids = [...people].sort((a, b) => a - b);
  const payer = payerId === undefined ? -1 : ids.indexOf(payerId);
  if (payer > 0) [ids[0], ids[payer]] = [ids[payer], ids[0]];
  const amounts = splitEvenly(total, ids.length);
  return new Map(ids.map((id, i) => [id, amounts[i]]));
}

/**
 * Format a date string (ISO) to a readable format.
 */
export function formatDate(dateStr: string): string {
  const date = new Date(dateStr + "T00:00:00");
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Where the group lives. "Today" on the server means today here. */
export const GROUP_TIME_ZONE = "America/Vancouver";

// Older ICU builds still turn Vancouver's clocks back in November 2026.
// B.C. stays on UTC-7 after the March 2026 change. Use IANA's historical
// rules for earlier dates and its current rules whenever ICU knows them.
const legacyPacific = new Intl.DateTimeFormat("en-US", {
  timeZone: GROUP_TIME_ZONE, hour: "2-digit", hourCycle: "h23",
}).format(Date.UTC(2027, 0, 1, 7)) !== "00";

export function groupTimeZone(now: Date): string {
  return legacyPacific && now.getTime() >= Date.UTC(2026, 10, 1, 9)
    ? "Etc/GMT+7" : GROUP_TIME_ZONE;
}

/**
 * Today's date as YYYY-MM-DD. In the browser that is the device's own calendar
 * day; on the server it is the group's. Never the UTC day, which is already
 * tomorrow in Vancouver from late afternoon on.
 */
export function todayString(now = new Date()): string {
  const zone = typeof window === "undefined" ? GROUP_TIME_ZONE : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone === GROUP_TIME_ZONE ? groupTimeZone(now) : zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
