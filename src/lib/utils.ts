/**
 * Evaluate a simple math expression with + and -.
 * "12.50+8.99-3" -> 18.49
 * Trailing operators ignored: "10+" -> 10
 */
export function evaluateExpression(expr: string): number {
  const trimmed = expr.trim();
  if (!trimmed) return NaN;
  // Split into tokens: numbers and +/- operators
  const tokens = trimmed.match(/[+-]?[^+-]+/g);
  if (!tokens) return NaN;
  let sum = 0;
  for (const token of tokens) {
    const val = parseFloat(token.trim());
    if (isNaN(val)) return NaN;
    sum += val;
  }
  return sum;
}

/**
 * Convert a dollar amount (string or number) to integer cents.
 * Supports simple math: "12.50+8.99" -> 2149
 */
export function dollarsToCents(dollars: string | number): number {
  const num = typeof dollars === "string" ? evaluateExpression(dollars) : dollars;
  if (isNaN(num)) return 0;
  return Math.round(num * 100);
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
  const base = Math.floor(totalCents / count);
  const remainder = totalCents % count;
  return Array.from({ length: count }, (_, i) =>
    base + (i < remainder ? 1 : 0)
  );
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

/**
 * Today's date as YYYY-MM-DD. In the browser that is the device's own calendar
 * day; on the server it is the group's. Never the UTC day, which is already
 * tomorrow in Vancouver from late afternoon on.
 */
export function todayString(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: typeof window === "undefined" ? GROUP_TIME_ZONE : undefined,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
