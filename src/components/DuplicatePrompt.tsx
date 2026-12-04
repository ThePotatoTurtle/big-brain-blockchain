"use client";

import { formatDate } from "@/lib/utils";
import type { PossibleDuplicate } from "@/lib/duplicates";

export type SaveResult =
  | { status: "saved" }
  | { status: "duplicate"; match: PossibleDuplicate };

/**
 * Save a new entry. The server holds back anything that looks like a repeat
 * and names the entry it matched; send again with `confirmed` to save it anyway.
 */
export async function postTransaction(
  body: object,
  confirmed = false
): Promise<SaveResult> {
  const res = await fetch("/api/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(confirmed ? { ...body, confirmDuplicate: true } : body),
  });
  if (res.ok) return { status: "saved" };

  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.possibleDuplicate) {
    return { status: "duplicate", match: data.possibleDuplicate };
  }
  throw new Error(data.error || "Failed to save");
}

/** Shown in place of the submit button when the server finds a likely repeat. */
export default function DuplicatePrompt({
  match,
  busy,
  onConfirm,
  onCancel,
}: {
  match: PossibleDuplicate;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="rounded-lg border border-border bg-background px-3 py-3">
      <p className="text-sm mb-3">
        Looks like <span className="font-medium">{match.item}</span> ({match.amount},{" "}
        {formatDate(match.date)}, paid by {match.payer}). Add anyway?
      </p>
      <div className="flex gap-2">
        <button
          onClick={onConfirm}
          disabled={busy}
          className="flex-1 py-3 bg-accent text-white font-medium rounded-lg transition-colors hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {busy ? "Submitting..." : "Add anyway"}
        </button>
        <button
          onClick={onCancel}
          disabled={busy}
          className="flex-1 py-3 border border-border font-medium rounded-lg transition-colors hover:bg-card disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
