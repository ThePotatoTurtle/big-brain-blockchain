"use client";

import { useEffect, useState } from "react";
import type { DeletedEntry } from "@/lib/restore";

const SHOWN_MS = 12_000;

/**
 * "Deleted X. Undo", shown for a few seconds after a delete. Give it a new
 * `key` for each delete so the countdown starts afresh.
 */
export default function UndoToast({
  entries,
  onRestored,
  onDone,
}: {
  entries: DeletedEntry[];
  onRestored: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (busy) return;
    const timer = setTimeout(onDone, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [busy, onDone]);

  const undo = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/transactions/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Could not undo");
      }
      onRestored();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not undo");
      setBusy(false);
    }
  };

  return (
    <div
      role="status"
      className="fixed left-4 right-4 bottom-20 md:bottom-6 z-40 mx-auto max-w-sm flex items-center gap-3 bg-foreground text-background rounded-xl shadow-2xl pl-4 pr-2 py-2"
    >
      <p className="text-sm min-w-0 flex-1 truncate">
        {error || (
          <>
            Deleted <span className="font-medium">{entries[0].conversionBatchId ? "conversion" : entries[0].item}</span>
          </>
        )}
      </p>
      <button
        onClick={undo}
        disabled={busy}
        className="px-3 py-1.5 text-sm font-semibold underline underline-offset-4 rounded-lg hover:bg-background/10 transition-colors disabled:opacity-70"
      >
        {busy ? "Restoring..." : error ? "Try again" : "Undo"}
      </button>
    </div>
  );
}
