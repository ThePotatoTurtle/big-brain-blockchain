import { isCategory, type Category } from "@/lib/categories";
import type { TransactionWithDetails } from "@/lib/types";

/** Filters for the Transactions list. Client-safe (no database imports). */
export interface TransactionFilters {
  q?: string; // matches item or notes, case-insensitive
  userId?: number; // has a ledger line on the entry
  type?: "expense" | "settlement";
  category?: Category | "none"; // "none" = expenses without one
  from?: string; // YYYY-MM-DD inclusive
  to?: string; // YYYY-MM-DD inclusive
  id?: number; // single entry (deep link)
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validLedgerDate(date: string): boolean {
  if (typeof date !== "string" || !DATE_RE.test(date) || date.startsWith("0000")) return false;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function validLedgerId(id: number): boolean {
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647;
}

type ParamSource = { get(name: string): string | null | undefined };

/** Parse filters from a query string, dropping anything malformed. */
export function filtersFromParams(params: ParamSource): TransactionFilters {
  const filters: TransactionFilters = {};
  const q = params.get("q")?.trim();
  if (q) filters.q = q;
  const userId = Number(params.get("user"));
  if (validLedgerId(userId)) filters.userId = userId;
  const type = params.get("type");
  if (type === "expense" || type === "settlement") filters.type = type;
  const category = params.get("category");
  if (category === "none" || isCategory(category)) filters.category = category;
  const from = params.get("from");
  if (from && validLedgerDate(from)) filters.from = from;
  const to = params.get("to");
  if (to && validLedgerDate(to)) filters.to = to;
  const id = Number(params.get("id"));
  if (validLedgerId(id)) filters.id = id;
  return filters;
}

/** Serialize filters as a query string (no leading "?"); empty when none set. */
export function filtersToQuery(filters: TransactionFilters): string {
  const params = new URLSearchParams();
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  if (filters.userId) params.set("user", String(filters.userId));
  if (filters.type) params.set("type", filters.type);
  if (filters.category) params.set("category", filters.category);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.id) params.set("id", String(filters.id));
  return params.toString();
}

export function hasActiveFilters(filters: TransactionFilters): boolean {
  return filtersToQuery(filters) !== "";
}

/** Re-read the visible range from the beginning. A change to the filter's
 * membership can shift the next item across the previous page boundary. */
export async function fetchTransactionWindow(filters: TransactionFilters, limit: number) {
  const params = new URLSearchParams(filtersToQuery(filters));
  params.set("offset", "0");
  params.set("limit", String(limit));
  const res = await fetch(`/api/transactions?${params}`);
  if (!res.ok) throw new Error("Failed to fetch transactions");
  return (await res.json()) as { transactions: TransactionWithDetails[]; total: number; uncategorised: number };
}
