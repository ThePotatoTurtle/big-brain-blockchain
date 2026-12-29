"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import type { TransactionWithDetails } from "@/lib/types";
import TransactionCard from "./TransactionCard";
import EditReceiptModal from "./EditReceiptModal";
import { centsToDisplay, dollarsToCents, formatDate, evaluateExpression, evenShares } from "@/lib/utils";
import { resolveSplit } from "@/lib/entry-split";
import { changesBalances, requestPrefill, settlementMethod } from "@/lib/entry-prefill";
import { USERS } from "@/lib/users";
import { isReceiptNotes } from "@/lib/receipt";
import AmountChips from "./AmountChips";
import CategorySelect from "./CategorySelect";
import UndoToast from "./UndoToast";
import type { DeletedEntry } from "@/lib/restore";
import TransactionFilterBar from "./TransactionFilterBar";
import { fetchTransactionWindow, filtersToQuery, hasActiveFilters, type TransactionFilters } from "@/lib/transaction-filters";

interface EditFormState {
  type: "expense" | "settlement";
  category: string; // "" = none; always "" on settlements
  date: string;
  item: string;
  notes: string;
  // expense
  payers: { id: string; userId: number; amount: string }[];
  totalAmount: string;
  shares: { userId: number; included: boolean; amount: string }[];
  // settlement
  fromUserId: number;
  toUserId: number;
  settlementAmount: string;
}

let editPayerIdCounter = 0;

function initEditForm(t: TransactionWithDetails): EditFormState {
  if (t.type === "settlement") {
    const fromLine = t.lines.find((l) => l.amount > 0);
    const toLine = t.lines.find((l) => l.amount < 0);
    return {
      type: "settlement",
      category: "",
      date: t.date,
      item: settlementMethod(t),
      notes: t.notes ?? "",
      payers: [{ id: `ep-${editPayerIdCounter++}`, userId: 0, amount: "" }],
      totalAmount: "",
      shares: USERS.map((u) => ({ userId: u.id, included: false, amount: "" })),
      fromUserId: fromLine?.userId ?? 0,
      toUserId: toLine?.userId ?? 0,
      settlementAmount: fromLine ? (fromLine.amount / 100).toFixed(2) : "",
    };
  }

  // Match Stats and Ask, including old bills with multiple payers.
  const { payers, shares } = resolveSplit(t);
  const byUser = new Map(shares.map((s) => [s.userId, s.amountCents]));
  const total = payers.reduce((sum, p) => sum + p.amountCents, 0);
  return {
    type: "expense",
    category: t.category ?? "",
    date: t.date,
    item: t.item,
    notes: t.notes ?? "",
    payers: (payers.length ? payers : [{ userId: 0, amountCents: 0 }]).map((p) => ({
      id: `ep-${editPayerIdCounter++}`,
      userId: p.userId,
      amount: (p.amountCents / 100).toFixed(2),
    })),
    totalAmount: (total / 100).toFixed(2),
    shares: USERS.map((u) => {
      const cents = byUser.get(u.id);
      return { userId: u.id, included: cents !== undefined, amount: cents !== undefined ? (cents / 100).toFixed(2) : "" };
    }),
    fromUserId: 0,
    toUserId: 0,
    settlementAmount: "",
  };
}

export default function TransactionList({
  initialTransactions,
  initialTotal,
  initialFilters = {},
  initialUncategorised = 0,
}: {
  initialTransactions: TransactionWithDetails[];
  initialTotal: number;
  initialFilters?: TransactionFilters;
  /** Expenses without a category, whatever the filters. */
  initialUncategorised?: number;
}) {
  const router = useRouter();
  const [transactions, setTransactions] =
    useState<TransactionWithDetails[]>(initialTransactions);
  const [total, setTotal] = useState(initialTotal);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState<TransactionFilters>(initialFilters);
  const [uncategorised, setUncategorised] = useState(initialUncategorised);
  const activeFilters = useRef(initialFilters);
  const windowSize = useRef(Math.max(initialTransactions.length, 20));
  const [loadError, setLoadError] = useState(false);
  const [searching, setSearching] = useState(false);
  // Bumped on every list replacement so a slower, older response is dropped
  const requestSeq = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TransactionWithDetails | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [undoEntries, setUndoEntries] = useState<DeletedEntry[] | null>(null);
  const closeUndo = useCallback(() => {
    setUndoEntries((current) => current === undoEntries ? null : current);
  }, [undoEntries]);

  // Edit state — receipt entries get their own modal
  const [editTarget, setEditTarget] = useState<TransactionWithDetails | null>(null);
  const [editForm, setEditForm] = useState<EditFormState | null>(null);
  const [savedForm, setSavedForm] = useState<EditFormState | null>(null); // as opened
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState("");
  const [receiptEditTarget, setReceiptEditTarget] = useState<TransactionWithDetails | null>(null);

  const hasMore = transactions.length < total;

  // Replace the list from the top (filter change, or refresh after an edit)
  const reload = useCallback(
    async (quiet = false) => {
      const seq = ++requestSeq.current;
      if (!quiet) setSearching(true);
      try {
        const data = await fetchTransactionWindow(activeFilters.current, windowSize.current);
        if (seq !== requestSeq.current) return;
        setTransactions(data.transactions);
        setTotal(data.total);
        setUncategorised(data.uncategorised);
        setLoadError(false);
      } catch (err) {
        if (seq === requestSeq.current) setLoadError(true);
        console.error("Failed to load transactions:", err);
      } finally {
        if (seq === requestSeq.current) setSearching(false);
      }
    },
    []
  );

  const handleFiltersChange = useCallback(
    (next: TransactionFilters) => {
      ++requestSeq.current;
      activeFilters.current = next;
      windowSize.current = 20;
      setSearching(true);
      setFilters(next);
      // Keep the URL shareable without triggering a server re-render
      const qs = filtersToQuery(next);
      window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => reload(), 300);
    },
    [reload]
  );

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);

  // A background classification may remove a row before the next page is
  // requested. Reconcile the whole filtered window rather than skipping it.
  const loadMore = useCallback(async () => {
    if (loading || searching || loadError || !hasMore) return;
    setLoading(true);
    try {
      windowSize.current = transactions.length + 20;
      await reload(true);
    } finally {
      setLoading(false);
    }
  }, [loading, searching, loadError, hasMore, reload, transactions.length]);

  // The classifier runs after the save response. Recheck while it may be
  // working, then stop polling even if genuinely ambiguous items remain.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void reload(true);
    };
    window.addEventListener("focus", refresh);
    const timers = uncategorised > 0
      ? [3000, 10000, 25000, 50000].map((ms) => setTimeout(refresh, ms))
      : [];
    return () => {
      window.removeEventListener("focus", refresh);
      timers.forEach(clearTimeout);
    };
  }, [uncategorised, reload, editTarget, receiptEditTarget]);

  const handleDeleteClick = useCallback((id: number) => {
    const target = transactions.find((tx) => tx.id === id);
    if (target) setDeleteTarget(target);
  }, [transactions]);

  const handleEditClick = useCallback((t: TransactionWithDetails) => {
    if (t.type === "expense" && isReceiptNotes(t.notes)) {
      setReceiptEditTarget(t);
    } else {
      setEditTarget(t);
      const form = initEditForm(t);
      setEditForm(form);
      setSavedForm(form);
      setEditError("");
    }
  }, []);

  // Serialise saves per entry. The newest choice stays visible even if a
  // previous request or an unrelated list refresh is still in flight.
  const writes = useRef(new Map<number, Promise<void>>());
  const [pendingLabels, setPendingLabels] = useState(new Map<number, string | null>());
  const handleCategoryChange = useCallback(
    async (id: number, category: string | null) => {
      setPendingLabels((labels) => new Map(labels).set(id, category));
      const save = async () => {
        const res = await fetch("/api/transactions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, category }),
        });
        if (!res.ok) throw new Error((await res.json()).error);
      };
      const previous = writes.current.get(id) ?? Promise.resolve();
      const work = previous.then(save, save);
      writes.current.set(id, work);
      try {
        await work;
      } catch (err) {
        console.error("Setting the category failed:", err);
        if (writes.current.get(id) === work) alert("Couldn't save the category");
      }
      if (writes.current.get(id) !== work) return;
      await reload(true);
      if (writes.current.get(id) !== work) return;
      writes.current.delete(id);
      setPendingLabels((labels) => {
        const next = new Map(labels);
        next.delete(id);
        return next;
      });
    },
    [reload]
  );

  // "Add again": the same entry, dated today, waiting in the New Entry form
  const handleRepeatClick = useCallback(
    (t: TransactionWithDetails) => {
      const hint = `Copied from ${t.item} (${formatDate(t.date)}). Check the amount before adding it.`;
      if (t.type === "settlement") {
        const from = t.lines.find((l) => l.amount > 0);
        const to = t.lines.find((l) => l.amount < 0);
        requestPrefill({
          type: "settlement",
          item: settlementMethod(t),
          hint,
          fromUserId: from?.userId,
          toUserId: to?.userId,
          amountCents: from?.amount,
        });
      } else {
        const { payers, shares } = resolveSplit(t);
        const totalCents = payers.reduce((sum, p) => sum + p.amountCents, 0);
        requestPrefill({ type: "expense", item: t.item, hint, totalCents, payers, shares });
      }
      router.push("/");
    },
    [router]
  );

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/transactions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deleteTarget.id }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to delete");
        return;
      }
      const data = await res.json();
      setUndoEntries(data.deleted?.length ? data.deleted : null);
      setTransactions((prev) => prev.filter((t) => t.id !== deleteTarget.id));
      await reload(true);
    } catch (err) {
      console.error("Delete failed:", err);
      alert("Failed to delete transaction");
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  }, [deleteTarget, reload]);

  // Saved on its own: rebuilding an old entry's amounts from its ledger lines
  // isn't always exact, so a new label must not send them back.
  const onlyCategoryChanged =
    !!editForm &&
    !!savedForm &&
    editForm.category !== savedForm.category &&
    JSON.stringify({ ...editForm, category: "" }) === JSON.stringify({ ...savedForm, category: "" });

  const submitEdit = useCallback(async () => {
    if (!editTarget || !editForm) return;
    setEditSubmitting(true);
    setEditError("");

    try {
      let reqBody: Record<string, unknown>;

      if (onlyCategoryChanged) {
        reqBody = { id: editTarget.id, category: editForm.category || null };
      } else if (editForm.type === "expense") {
        const totalCents = dollarsToCents(editForm.totalAmount);
        const isMulti = editForm.payers.length > 1;
        const payersPayload = isMulti
          ? editForm.payers.map((p) => ({ userId: p.userId, amountCents: dollarsToCents(p.amount) }))
          : [{ userId: editForm.payers[0].userId, amountCents: totalCents }];
        const sharesPayload = editForm.shares
          .filter((s) => s.included)
          .map((s) => ({ userId: s.userId, amountCents: dollarsToCents(s.amount) }));

        reqBody = {
          id: editTarget.id,
          type: "expense",
          ...(editForm.category === (editTarget.category ?? "") ? {} : { category: editForm.category || null }),
          date: editForm.date,
          item: editForm.item.trim(),
          notes: editForm.notes.trim() || undefined,
          createdById: editForm.payers[0].userId,
          payers: payersPayload,
          totalAmountCents: totalCents,
          shares: sharesPayload,
        };
      } else {
        reqBody = {
          id: editTarget.id,
          type: "settlement",
          date: editForm.date,
          item: editForm.item.trim() || "Settlement",
          notes: editForm.notes.trim() || undefined,
          createdById: editForm.fromUserId,
          fromUserId: editForm.fromUserId,
          toUserId: editForm.toUserId,
          amountCents: dollarsToCents(editForm.settlementAmount),
        };
      }

      const res = await fetch("/api/transactions", {
        method: onlyCategoryChanged ? "PATCH" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(onlyCategoryChanged ? reqBody : { ...reqBody, editVersion: editTarget.editVersion }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to update");
      }
      await reload();

      setEditTarget(null);
      setEditForm(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setEditSubmitting(false);
    }
  }, [editTarget, editForm, onlyCategoryChanged, reload]);

  // Intersection observer for infinite scroll
  useEffect(() => {
    const sentinel = document.getElementById("load-more-sentinel");
    if (!sentinel || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          loadMore();
        }
      },
      { threshold: 0.1 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore]);

  // Edit form helpers
  const ef = editForm;
  const editTotalCents = ef ? dollarsToCents(ef.totalAmount) : 0;
  const editSharesSum = ef
    ? ef.shares.filter((s) => s.included).reduce((sum, s) => sum + dollarsToCents(s.amount), 0)
    : 0;
  const editSharesMatch = editTotalCents !== 0 && editSharesSum === editTotalCents &&
    ef?.shares.every((s) => !s.included || !s.amount.trim() || Number.isFinite(evaluateExpression(s.amount)));
  const editIsNegative = editTotalCents < 0;
  const editIncludedCount = ef ? ef.shares.filter((s) => s.included).length : 0;
  const editIsMultiPayer = ef ? ef.payers.length > 1 : false;
  const editPayersSumCents = ef && editIsMultiPayer
    ? ef.payers.reduce((sum, p) => sum + dollarsToCents(p.amount), 0)
    : editTotalCents;
  const editPayersMatch = editIsMultiPayer ? editTotalCents !== 0 && editPayersSumCents === editTotalCents : true;

  const canSubmitEdit = onlyCategoryChanged || (ef
    ? ef.type === "expense"
      ? ef.item.trim() && ef.date && ef.payers.every((p) => p.userId > 0 && (!editIsMultiPayer || dollarsToCents(p.amount) !== 0)) && editPayersMatch && editTotalCents !== 0 && editIncludedCount > 0 && editSharesMatch &&
        changesBalances(ef.payers, ef.shares, editTotalCents)
      : ef.item.trim() && ef.date && ef.fromUserId > 0 && ef.toUserId > 0 && dollarsToCents(ef.settlementAmount) > 0 && ef.fromUserId !== ef.toUserId
    : false);

  const handleEditSplitEvenly = () => {
    if (!ef || editTotalCents === 0 || editIncludedCount === 0) return;
    const people = ef.shares.filter((s) => s.included).map((s) => s.userId);
    const byUser = evenShares(editTotalCents, people, ef.payers[0]?.userId);
    setEditForm({
      ...ef,
      shares: ef.shares.map((s) => {
        const cents = s.included ? byUser.get(s.userId) : undefined;
        if (cents === undefined) return s;
        return { ...s, amount: (cents / 100).toFixed(2) };
      }),
    });
  };

  const filtersActive = hasActiveFilters(filters);

  return (
    <>
      <div className="space-y-3">
        <TransactionFilterBar
          filters={filters}
          onChange={handleFiltersChange}
          total={total}
          loading={searching}
        />

        {loadError && (
          <button onClick={() => reload()} className="text-sm text-accent">Couldn’t refresh transactions. Try again</button>
        )}
        {uncategorised > 0 && filters.category !== "none" && (
          <button
            onClick={() => handleFiltersChange({ category: "none" })}
            className="block px-1 text-xs text-accent hover:underline"
          >
            {uncategorised} uncategorised {uncategorised === 1 ? "expense" : "expenses"} ›
          </button>
        )}

        {transactions.length === 0 && !searching && (
          <div className="bg-card rounded-xl p-8 text-center">
            <p className="text-muted">
              {filtersActive ? "No transactions match these filters." : "No transactions yet."}
            </p>
          </div>
        )}

        {transactions.map((t) => (
          <TransactionCard
            key={t.id}
            transaction={pendingLabels.has(t.id) ? { ...t, category: pendingLabels.get(t.id) } : t}
            onDelete={handleDeleteClick} onEdit={handleEditClick}
            onRepeat={handleRepeatClick} onCategory={handleCategoryChange}
          />
        ))}

        {hasMore && (
          <div id="load-more-sentinel" className="py-4 text-center">
            {loading ? (
              <span className="text-sm text-muted">Loading more...</span>
            ) : (
              <button
                onClick={loadMore}
                className="text-sm text-accent hover:underline"
              >
                Load more
              </button>
            )}
          </div>
        )}
      </div>

      {undoEntries && (
        <UndoToast
          key={undoEntries[0].id}
          entries={undoEntries}
          onRestored={() => reload()}
          onDone={closeUndo}
        />
      )}

      {/* Delete confirmation modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          onClick={() => !deleting && setDeleteTarget(null)}
        >
          <div
            className="bg-card rounded-xl p-6 mx-4 max-w-sm w-full space-y-4 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">Delete transaction?</h3>
            <p className="text-sm text-muted">
              This will delete{" "}
              <span className="text-foreground font-medium">{deleteTarget.item}</span>
              {deleteTarget.totalAmountCents != null && (
                <> ({centsToDisplay(deleteTarget.totalAmountCents)})</>
              )}
              {" "}and update all balances.
            </p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="px-4 py-2 text-sm rounded-lg bg-background text-foreground hover:bg-muted/20 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                disabled={deleting}
                className="px-4 py-2 text-sm rounded-lg bg-negative text-white font-medium hover:bg-negative/80 transition-colors disabled:opacity-50"
              >
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receipt edit modal */}
      {receiptEditTarget && (
        <EditReceiptModal
          transaction={receiptEditTarget}
          onClose={() => setReceiptEditTarget(null)}
          onSaved={() => {
            void reload();
            setReceiptEditTarget(null);
          }}
        />
      )}

      {/* Edit modal */}
      {editTarget && ef && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
          onClick={() => !editSubmitting && (setEditTarget(null), setEditForm(null))}
        >
          <div
            className="bg-card rounded-xl p-5 mx-4 max-w-md w-full shadow-lg max-h-[90vh] overflow-y-auto space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold">Edit {ef.type === "settlement" ? "settlement" : "expense"}</h3>

            {ef.type === "expense" && !editTarget.payers?.length && (
              <p className="text-xs text-muted">Estimated split · Category edits preserve amounts</p>
            )}
            {/* Date & Item */}
            <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted mb-1">Date</label>
                <input
                  type="date"
                  value={ef.date}
                  onChange={(e) => setEditForm({ ...ef, date: e.target.value })}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent appearance-none"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">
                  {ef.type === "settlement" ? "Method" : "Item"}
                </label>
                <input
                  type="text"
                  value={ef.item}
                  onChange={(e) => setEditForm({ ...ef, item: e.target.value })}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent"
                />
              </div>
            </div>

            {ef.type === "expense" && (
              <CategorySelect
                value={ef.category}
                onChange={(category) => setEditForm({ ...ef, category })}
              />
            )}

            <div>
              <label className="block text-xs text-muted mb-1">Notes</label>
              <input
                type="text"
                value={ef.notes}
                onChange={(e) => setEditForm({ ...ef, notes: e.target.value })}
                placeholder="Optional"
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent"
              />
            </div>

            {ef.type === "expense" && (
              <>
                {/* Payers */}
                {!editIsMultiPayer && (
                  <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-muted mb-1">Paid by</label>
                      <select
                        value={ef.payers[0]?.userId ?? 0}
                        onChange={(e) => setEditForm({ ...ef, payers: [{ ...ef.payers[0], userId: Number(e.target.value) }] })}
                        className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${ef.payers[0]?.userId === 0 ? "text-muted" : ""}`}
                      >
                        <option value={0} disabled>Select...</option>
                        {USERS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                      </select>
                      <button
                        onClick={() => setEditForm({
                          ...ef,
                          payers: [
                            { ...ef.payers[0], amount: ef.totalAmount },
                            { id: `ep-${editPayerIdCounter++}`, userId: 0, amount: "" },
                          ],
                        })}
                        className="mt-1.5 text-xs text-accent hover:text-accent/80"
                      >
                        + Add payer
                      </button>
                    </div>
                    <div>
                      <label className="block text-xs text-muted mb-1">Total</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">$</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={ef.totalAmount}
                          onChange={(e) => setEditForm({ ...ef, totalAmount: e.target.value })}
                          className="w-full bg-background border border-border rounded-lg pl-7 pr-16 py-2 text-sm focus:outline-none focus:border-accent"
                        />
                        <AmountChips
                          value={ef.totalAmount}
                          onChange={(v) => setEditForm({ ...ef, totalAmount: v })}
                        />
                      </div>
                    </div>
                  </div>
                )}

                {editIsMultiPayer && (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs text-muted mb-1">Total</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">$</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={ef.totalAmount}
                          onChange={(e) => setEditForm({ ...ef, totalAmount: e.target.value })}
                          className="w-full bg-background border border-border rounded-lg pl-7 pr-16 py-2 text-sm focus:outline-none focus:border-accent"
                        />
                        <AmountChips
                          value={ef.totalAmount}
                          onChange={(v) => setEditForm({ ...ef, totalAmount: v })}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-muted mb-1">Paid by</label>
                      <div className="space-y-2">
                        {ef.payers.map((p) => {
                          const selectedByOthers = new Set(ef.payers.filter((o) => o.id !== p.id && o.userId > 0).map((o) => o.userId));
                          return (
                            <div key={p.id} className="flex items-center gap-2">
                              <select
                                value={p.userId}
                                onChange={(e) => setEditForm({
                                  ...ef,
                                  payers: ef.payers.map((pp) => pp.id === p.id ? { ...pp, userId: Number(e.target.value) } : pp),
                                })}
                                className={`flex-1 bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${p.userId === 0 ? "text-muted" : ""}`}
                              >
                                <option value={0} disabled>Select...</option>
                                {USERS.map((u) => <option key={u.id} value={u.id} disabled={selectedByOthers.has(u.id)}>{u.name}</option>)}
                              </select>
                              <div className="relative flex-1">
                                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted text-xs">$</span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={p.amount}
                                  onChange={(e) => {
                                    const updated = ef.payers.map((pp) => pp.id === p.id ? { ...pp, amount: e.target.value } : pp);
                                    const sum = updated.reduce((s, pp) => s + dollarsToCents(pp.amount), 0);
                                    setEditForm({ ...ef, payers: updated, totalAmount: sum !== 0 ? (sum / 100).toFixed(2) : "" });
                                  }}
                                  className="w-full bg-background border border-border rounded-lg pl-5 pr-2 py-2 text-sm focus:outline-none focus:border-accent"
                                />
                              </div>
                              <button
                                onClick={() => {
                                  const updated = ef.payers.filter((pp) => pp.id !== p.id);
                                  setEditForm({ ...ef, payers: updated });
                                }}
                                className="text-muted hover:text-negative text-lg leading-none px-1"
                              >&times;</button>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex items-center justify-between mt-1.5">
                        <button
                          onClick={() => setEditForm({ ...ef, payers: [...ef.payers, { id: `ep-${editPayerIdCounter++}`, userId: 0, amount: "" }] })}
                          className="text-xs text-accent hover:text-accent/80"
                        >+ Add payer</button>
                        {editTotalCents !== 0 && (
                          <span className={`text-xs font-mono ${editPayersMatch ? "text-positive" : "text-negative"}`}>
                            {centsToDisplay(editPayersSumCents)} / {centsToDisplay(editTotalCents)} {editPayersMatch ? "\u2713" : "\u2717"}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Shares */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="text-xs text-muted">Split among</label>
                    <div className="flex gap-2">
                      <button
                        onClick={() => setEditForm({ ...ef, shares: ef.shares.map((s) => ({ ...s, included: true })) })}
                        className="px-3 py-1.5 text-xs font-medium text-accent bg-accent/10 rounded-md hover:bg-accent/20"
                      >All</button>
                      <button
                        onClick={() => setEditForm({ ...ef, shares: ef.shares.map((s) => ({ ...s, included: false, amount: "" })) })}
                        className="px-3 py-1.5 text-xs font-medium text-muted bg-background rounded-md hover:bg-card-hover"
                      >None</button>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    {ef.shares.map((s) => {
                      const user = USERS.find((u) => u.id === s.userId)!;
                      return (
                        <div key={s.userId} className="flex items-center gap-2">
                          <button
                            onClick={() => setEditForm({
                              ...ef,
                              shares: ef.shares.map((ss) => ss.userId === s.userId ? { ...ss, included: !ss.included, amount: ss.included ? "" : ss.amount } : ss),
                            })}
                            className={`w-6 h-6 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${s.included ? "border-accent bg-accent" : "border-border bg-background"}`}
                          >
                            {s.included && (
                              <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                              </svg>
                            )}
                          </button>
                          <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: user.color }} />
                          <span className="text-sm w-16 truncate">{user.name}</span>
                          {s.included && (
                            <div className="relative flex-1">
                              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted text-xs">$</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={s.amount}
                                onChange={(e) => setEditForm({
                                  ...ef,
                                  shares: ef.shares.map((ss) => ss.userId === s.userId ? { ...ss, amount: e.target.value } : ss),
                                })}
                                placeholder="0.00"
                                className="w-full bg-background border border-border rounded-md pl-5 pr-2 py-1.5 text-xs focus:outline-none focus:border-accent"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between mt-3">
                    <button
                      onClick={handleEditSplitEvenly}
                      disabled={editIncludedCount === 0 || editTotalCents === 0}
                      className="px-3 py-1.5 text-xs font-medium text-accent bg-accent/10 rounded-md hover:bg-accent/20 disabled:text-muted disabled:bg-background disabled:opacity-50"
                    >Split evenly ({editIncludedCount})</button>
                    {editIsNegative && editIncludedCount > 0 && (
                      <span className="text-[11px] text-amber-400 mr-2">Negative — rebate/refund</span>
                    )}
                    {editTotalCents !== 0 && editIncludedCount > 0 && (
                      <span className={`text-xs font-mono ${editSharesMatch ? "text-positive" : "text-negative"}`}>
                        {centsToDisplay(editSharesSum)} / {centsToDisplay(editTotalCents)} {editSharesMatch ? "\u2713" : "\u2717"}
                      </span>
                    )}
                  </div>
                </div>
              </>
            )}

            {ef.type === "settlement" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-muted mb-1">From</label>
                    <select
                      value={ef.fromUserId}
                      onChange={(e) => {
                        const id = Number(e.target.value);
                        setEditForm({ ...ef, fromUserId: id, toUserId: id === ef.toUserId ? 0 : ef.toUserId });
                      }}
                      className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${ef.fromUserId === 0 ? "text-muted" : ""}`}
                    >
                      <option value={0} disabled>Select...</option>
                      {USERS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-muted mb-1">To</label>
                    <select
                      value={ef.toUserId}
                      onChange={(e) => setEditForm({ ...ef, toUserId: Number(e.target.value) })}
                      className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${ef.toUserId === 0 ? "text-muted" : ""}`}
                    >
                      <option value={0} disabled>Select...</option>
                      {USERS.filter((u) => u.id !== ef.fromUserId).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Amount</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={ef.settlementAmount}
                      onChange={(e) => setEditForm({ ...ef, settlementAmount: e.target.value })}
                      className="w-full bg-background border border-border rounded-lg pl-7 pr-3 py-2 text-sm focus:outline-none focus:border-accent"
                    />
                  </div>
                </div>
              </div>
            )}

            {editError && (
              <div className="text-negative text-sm bg-negative/10 rounded-lg px-3 py-2">{editError}</div>
            )}

            <div className="flex gap-3 justify-end pt-1">
              <button
                onClick={() => { setEditTarget(null); setEditForm(null); }}
                disabled={editSubmitting}
                className="px-4 py-2 text-sm rounded-lg bg-background text-foreground hover:bg-muted/20 transition-colors"
              >Cancel</button>
              <button
                onClick={submitEdit}
                disabled={!canSubmitEdit || editSubmitting}
                className="px-4 py-2 text-sm rounded-lg bg-accent text-white font-medium hover:bg-accent/90 transition-colors disabled:opacity-40"
              >{editSubmitting ? "Saving..." : "Save"}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
