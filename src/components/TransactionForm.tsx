"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { USERS } from "@/lib/users";
import { todayString, dollarsToCents, splitEvenly, centsToDisplay } from "@/lib/utils";
import type { CreateTransactionRequest } from "@/lib/types";
import AmountChips from "./AmountChips";
import DuplicatePrompt, { postTransaction } from "./DuplicatePrompt";
import type { PossibleDuplicate } from "@/lib/duplicates";
import VoiceEntryButton from "./VoiceEntryButton";
import ItemInput from "./ItemInput";
import type { ItemSuggestion } from "@/lib/item-suggestions";
import { ENTRY_FORM_ID, PREFILL_EVENT, takePrefill, type EntryPrefill } from "@/lib/entry-prefill";
import { formItemValue, type VoiceParsedEntry } from "@/lib/voice/schema";

/** Compress large images (esp. PNG clipboard pastes) to JPEG ≤ 4MB */
function compressImage(file: File, maxBytes = 4 * 1024 * 1024): Promise<File> {
  return new Promise((resolve) => {
    if (file.size <= maxBytes || !file.type.startsWith("image/")) {
      resolve(file);
      return;
    }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      const maxDim = 2400;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (blob) {
            const compressed = new File(
              [blob],
              file.name.replace(/\.\w+$/, ".jpg") || "image.jpg",
              { type: "image/jpeg" }
            );
            resolve(compressed);
          } else {
            resolve(file);
          }
        },
        "image/jpeg",
        0.85
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

async function compressFiles(files: File[]): Promise<File[]> {
  return Promise.all(files.map((f) => compressImage(f)));
}

type TransactionType = "expense" | "settlement";

interface ShareEntry {
  userId: number;
  included: boolean;
  amount: string; // dollar string for input
}

interface PayerEntry {
  id: string;
  userId: number;
  amount: string; // dollar string for input
}

let payerIdCounter = 0;

export default function TransactionForm() {
  const router = useRouter();
  const [type, setType] = useState<TransactionType>("expense");
  const [date, setDate] = useState(todayString());
  const [item, setItem] = useState("");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  // Set while the "possible duplicate" question is showing. Keeps the files
  // already uploaded so confirming doesn't upload them a second time.
  const [pendingDuplicate, setPendingDuplicate] = useState<{
    match: PossibleDuplicate;
    attachmentUrls: { fileUrl: string; fileName: string }[];
  } | null>(null);

  // Expense fields — multi-payer support
  const [payers, setPayers] = useState<PayerEntry[]>([
    { id: `payer-${payerIdCounter++}`, userId: 0, amount: "" },
  ]);
  const isMultiPayer = payers.length > 1;
  const primaryPayerId = payers[0]?.userId ?? 0;
  const [totalAmount, setTotalAmount] = useState("");

  // Auto-fill total from payer amounts in multi-payer mode
  const syncTotalFromPayers = (updatedPayers: PayerEntry[]) => {
    const sum = updatedPayers.reduce((s, p) => s + dollarsToCents(p.amount), 0);
    setTotalAmount(sum > 0 ? (sum / 100).toFixed(2) : "");
  };
  const [shares, setShares] = useState<ShareEntry[]>(
    USERS.map((u) => ({ userId: u.id, included: false, amount: "" }))
  );

  // Restaurant split mode
  const [restaurantMode, setRestaurantMode] = useState(false);
  const [pretaxAmounts, setPretaxAmounts] = useState<Record<number, string>>({});

  // Settlement fields
  const [fromUserId, setFromUserId] = useState<number>(0);
  const [toUserId, setToUserId] = useState<number>(0);
  const [settlementAmount, setSettlementAmount] = useState("");

  // File upload
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  // Things the voice parser wants the user to double-check
  const [voiceNotes, setVoiceNotes] = useState<string[]>([]);

  // Paste images from clipboard
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const imageFiles = items
        .filter((it) => it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null);
      if (imageFiles.length > 0) {
        e.preventDefault();
        compressFiles(imageFiles).then((compressed) =>
          setFiles((prev) => [...prev, ...compressed])
        );
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, []);

  const toggleShare = (userId: number) => {
    setShares((prev) =>
      prev.map((s) =>
        s.userId === userId ? { ...s, included: !s.included, amount: s.included ? "" : s.amount } : s
      )
    );
    if (restaurantMode) {
      setPretaxAmounts((prev) => ({ ...prev, [userId]: "" }));
    }
  };

  const setShareAmount = (userId: number, amount: string) => {
    setShares((prev) =>
      prev.map((s) => (s.userId === userId ? { ...s, amount } : s))
    );
  };

  const setPretaxAmount = (userId: number, amount: string) => {
    setPretaxAmounts((prev) => ({ ...prev, [userId]: amount }));
  };

  /**
   * Fill the form from a dictated entry. Nothing is submitted — unheard fields
   * stay blank on purpose so the user completes and reviews them.
   *
   * By the time this runs any "I"/"we" placeholder has already been resolved by
   * VoiceEntryButton, so every userId here is a real person.
   */
  const applyVoiceEntry = useCallback(
    (p: VoiceParsedEntry) => {
      const notes: string[] = [...p.warnings];
      if (p.multipleEntriesDetected) {
        notes.unshift("Heard more than one entry — only the first was filled in.");
      }
      setVoiceNotes(notes);
      setError("");
      setSuccess("");

      setType(p.entryType);
      setDate(p.date || todayString());
      setItem(formItemValue(p));
      setNotes(p.notes ?? "");

      if (p.entryType === "settlement") {
        setFromUserId(p.settlementFrom ?? 0);
        setToUserId(p.settlementTo ?? 0);
        setSettlementAmount(
          p.settlementAmount === null ? "" : p.settlementAmount.toFixed(2)
        );
        return;
      }

      // --- expense ---
      const total = p.totalAmount;
      setTotalAmount(total === null ? "" : total.toFixed(2));

      setPayers(
        p.payers.length > 0
          ? p.payers.map((x) => ({
              id: `payer-${payerIdCounter++}`,
              userId: x.userId,
              // Only a multi-payer split needs per-payer amounts.
              amount:
                p.payers.length > 1 && x.amount !== null
                  ? x.amount.toFixed(2)
                  : "",
            }))
          : [{ id: `payer-${payerIdCounter++}`, userId: 0, amount: "" }]
      );

      const restaurant = p.mode === "restaurant" && p.pretaxAmounts.length > 0;
      setRestaurantMode(restaurant);
      setPretaxAmounts(
        restaurant
          ? Object.fromEntries(
              p.pretaxAmounts
                .filter((x) => x.amount !== null)
                .map((x) => [x.userId, (x.amount as number).toFixed(2)])
            )
          : {}
      );

      // Participants: restaurant mode derives them from the pre-tax rows.
      const participants = restaurant
        ? p.pretaxAmounts.map((x) => x.userId)
        : p.shares.map((x) => x.userId);
      const included = new Set(participants);

      // An even split is computed here rather than left for the user to tap,
      // matching handleSplitEvenly: magnitude first, extra cent to the payer.
      let evenByUser: Map<number, number> | null = null;
      const totalCents = total === null ? 0 : Math.round(total * 100);
      if (
        !restaurant &&
        p.splitMode === "even" &&
        totalCents !== 0 &&
        participants.length > 0
      ) {
        const amounts = splitEvenly(Math.abs(totalCents), participants.length).map(
          (v) => (totalCents < 0 ? -v : v)
        );
        const payerId = p.payers[0]?.userId ?? 0;
        const payerIdx = participants.indexOf(payerId);
        if (payerIdx > 0) {
          [amounts[0], amounts[payerIdx]] = [amounts[payerIdx], amounts[0]];
        }
        evenByUser = new Map(participants.map((uid, i) => [uid, amounts[i]]));
      }

      const explicitByUser = new Map(
        p.shares
          .filter((x) => x.amount !== null)
          .map((x) => [x.userId, x.amount as number])
      );

      setShares(
        USERS.map((u) => {
          if (!included.has(u.id)) return { userId: u.id, included: false, amount: "" };
          if (restaurant) return { userId: u.id, included: true, amount: "" };
          if (evenByUser?.has(u.id)) {
            return {
              userId: u.id,
              included: true,
              amount: ((evenByUser.get(u.id) as number) / 100).toFixed(2),
            };
          }
          if (p.splitMode === "explicit" && explicitByUser.has(u.id)) {
            return {
              userId: u.id,
              included: true,
              amount: (explicitByUser.get(u.id) as number).toFixed(2),
            };
          }
          return { userId: u.id, included: true, amount: "" };
        })
      );
    },
    []
  );

  /** Fill the form from another part of the site (see entry-prefill.ts). */
  const applyPrefill = useCallback((p: EntryPrefill) => {
    const dollars = (cents: number | undefined) =>
      cents === undefined ? "" : (cents / 100).toFixed(2);

    setVoiceNotes(p.hint ? [p.hint] : []);
    setError("");
    setSuccess("");
    setPendingDuplicate(null);
    setType(p.type);
    setDate(todayString());
    setItem(p.item ?? "");
    setNotes("");

    if (p.type === "settlement") {
      setFromUserId(p.fromUserId ?? 0);
      setToUserId(p.toUserId ?? 0);
      setSettlementAmount(dollars(p.amountCents));
    } else {
      const total = p.totalCents;
      const prefilledPayers = p.payers ?? [];
      setTotalAmount(dollars(total));
      setPayers(
        prefilledPayers.length > 0
          ? prefilledPayers.map((x) => ({
              id: `payer-${payerIdCounter++}`,
              userId: x.userId,
              amount: prefilledPayers.length > 1 ? dollars(x.amountCents) : "",
            }))
          : [{ id: `payer-${payerIdCounter++}`, userId: 0, amount: "" }]
      );
      setRestaurantMode(false);
      setPretaxAmounts({});

      // Even split: the odd cents go to the payer, same as handleSplitEvenly
      const payerId = prefilledPayers[0]?.userId;
      const people = [...(p.people ?? [])].sort(
        (a, b) => Number(b === payerId) - Number(a === payerId)
      );
      const even = total && total > 0 ? splitEvenly(total, people.length) : [];
      const byUser = new Map<number, number | undefined>(
        p.shares
          ? p.shares.map((s) => [s.userId, s.amountCents])
          : people.map((id, i) => [id, even[i]])
      );
      setShares(
        USERS.map((u) => ({
          userId: u.id,
          included: byUser.has(u.id),
          amount: dollars(byUser.get(u.id)),
        }))
      );
    }
    document.getElementById(ENTRY_FORM_ID)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    const onPrefill = () => {
      const prefill = takePrefill();
      if (prefill) applyPrefill(prefill);
    };
    window.addEventListener(PREFILL_EVENT, onPrefill);
    // Something may already be waiting from the page we came from
    window.dispatchEvent(new Event(PREFILL_EVENT));
    return () => window.removeEventListener(PREFILL_EVENT, onPrefill);
  }, [applyPrefill]);

  // The split as the last picked suggestion left it. Any change since then
  // makes a new array, so comparing the two tells whether it's been touched.
  const pickedShares = useRef<typeof shares | null>(null);
  const handlePickItem = (s: ItemSuggestion) => {
    setItem(s.name);
    // Tick last time's people, but never touch a split someone already started
    const untouched = shares === pickedShares.current && !Object.values(pretaxAmounts).some(Boolean);
    if (!untouched && shares.some((x) => x.included)) return;
    const next = shares.map((x) => ({ ...x, included: s.people.includes(x.userId) }));
    pickedShares.current = next;
    setShares(next);
  };

  const handleSplitEvenly = () => {
    const totalCents = dollarsToCents(totalAmount);
    if (totalCents === 0) return;

    const included = shares.filter((s) => s.included);
    if (included.length === 0) return;

    // Split the magnitude, then re-apply the sign (supports negative "rebate" entries)
    const splitAmounts = splitEvenly(Math.abs(totalCents), included.length).map((v) =>
      totalCents < 0 ? -v : v
    );
    // Give remainder cent(s) to the first payer instead of first person
    const payerIdx = included.findIndex((s) => s.userId === primaryPayerId);
    if (payerIdx > 0) {
      [splitAmounts[0], splitAmounts[payerIdx]] = [splitAmounts[payerIdx], splitAmounts[0]];
    }
    // Pair each amount with its owner BEFORE updating state. Advancing a
    // counter inside the updater makes it impure, and React invokes updaters
    // twice under StrictMode — the second pass ran off the end of the array
    // and wrote "NaN" into every share.
    const byUser = new Map(included.map((s, i) => [s.userId, splitAmounts[i]]));

    setShares((prev) =>
      prev.map((s) => {
        const cents = s.included ? byUser.get(s.userId) : undefined;
        if (cents === undefined) return s;
        return { ...s, amount: (cents / 100).toFixed(2) };
      })
    );
  };

  const handleRestaurantSplit = () => {
    const totalCents = dollarsToCents(totalAmount);
    if (totalCents <= 0) return;

    const included = shares.filter((s) => s.included);
    if (included.length === 0) return;

    const pretaxCents = included.map((s) => dollarsToCents(pretaxAmounts[s.userId] || "0"));
    const pretaxTotal = pretaxCents.reduce((sum, c) => sum + c, 0);
    if (pretaxTotal <= 0) return;

    // Calculate proportional shares using floor, then distribute remainder
    const rawShares = pretaxCents.map((pc) => Math.floor((pc / pretaxTotal) * totalCents));
    let remainderCents = totalCents - rawShares.reduce((sum, s) => sum + s, 0);

    // Give remainder cents to first payer first
    const payerIncludedIdx = included.findIndex((s) => s.userId === primaryPayerId);
    if (payerIncludedIdx >= 0 && remainderCents > 0) {
      const give = Math.min(remainderCents, remainderCents);
      rawShares[payerIncludedIdx] += give;
      remainderCents -= give;
    }
    // Distribute any leftover to others
    for (let i = 0; i < rawShares.length && remainderCents > 0; i++) {
      rawShares[i]++;
      remainderCents--;
    }

    // Keyed by user, not by position — see handleSplitEvenly above.
    const byUser = new Map(included.map((s, i) => [s.userId, rawShares[i]]));
    setShares((prev) =>
      prev.map((s) => {
        const cents = s.included ? byUser.get(s.userId) : undefined;
        if (cents === undefined) return s;
        return { ...s, amount: (cents / 100).toFixed(2) };
      })
    );
  };

  const sharesSumCents = shares
    .filter((s) => s.included)
    .reduce((sum, s) => sum + dollarsToCents(s.amount), 0);
  const totalCents = dollarsToCents(totalAmount);
  const sharesMatch = totalCents !== 0 && sharesSumCents === totalCents;
  const isNegative = totalCents < 0;
  const includedCount = shares.filter((s) => s.included).length;

  const pretaxTotal = shares
    .filter((s) => s.included)
    .reduce((sum, s) => sum + dollarsToCents(pretaxAmounts[s.userId] || "0"), 0);
  const canCalculateRestaurant = restaurantMode && totalCents > 0 && pretaxTotal > 0 && includedCount > 0;

  // Multi-payer validation
  const payerUserIds = new Set(payers.map((p) => p.userId));
  const allPayersSelected = payers.every((p) => p.userId > 0);
  const noDuplicatePayers =
    payerUserIds.size === payers.length || payers.some((p) => p.userId === 0);
  const payersSumCents = isMultiPayer
    ? payers.reduce((sum, p) => sum + dollarsToCents(p.amount), 0)
    : totalCents;
  const payersMatch = isMultiPayer ? totalCents !== 0 && payersSumCents === totalCents : true;

  const hasOtherThanPayer = shares.some((s) => s.included && !payerUserIds.has(s.userId));
  const canSubmitExpense =
    item.trim() &&
    date &&
    allPayersSelected &&
    noDuplicatePayers &&
    payersMatch &&
    totalCents !== 0 &&
    includedCount > 0 &&
    hasOtherThanPayer &&
    sharesMatch;

  const canSubmitSettlement =
    item.trim() &&
    date &&
    fromUserId > 0 &&
    toUserId > 0 &&
    dollarsToCents(settlementAmount) > 0 &&
    fromUserId !== toUserId;

  const canSubmit = type === "expense" ? canSubmitExpense : canSubmitSettlement;

  const resetForm = () => {
    setItem("");
    setNotes("");
    setTotalAmount("");
    setPayers([{ id: `payer-${payerIdCounter++}`, userId: 0, amount: "" }]);
    setShares(USERS.map((u) => ({ userId: u.id, included: false, amount: "" })));
    setPretaxAmounts({});
    setRestaurantMode(false);
    setSettlementAmount("");
    setFiles([]);
    setError("");
    setVoiceNotes([]);
  };

  const handleSubmit = async (confirmed = false) => {
    if (!canSubmit || isSubmitting) return;
    setIsSubmitting(true);
    setError("");
    setSuccess("");

    try {
      // Upload files first if any
      let attachmentUrls: { fileUrl: string; fileName: string }[] =
        (confirmed && pendingDuplicate?.attachmentUrls) || [];
      if (files.length > 0 && attachmentUrls.length === 0) {
        const formData = new FormData();
        files.forEach((f) => formData.append("files", f));
        const uploadRes = await fetch("/api/upload", {
          method: "POST",
          body: formData,
        });
        if (!uploadRes.ok) throw new Error("Failed to upload files");
        const uploadData = await uploadRes.json();
        attachmentUrls = uploadData.files;
      }

      let body: CreateTransactionRequest;

      if (type === "expense") {
        const payersPayload = isMultiPayer
          ? payers.map((p) => ({
              userId: p.userId,
              amountCents: dollarsToCents(p.amount),
            }))
          : [{ userId: primaryPayerId, amountCents: totalCents }];

        body = {
          type: "expense",
          date,
          item: item.trim(),
          notes: notes.trim() || undefined,
          createdById: payers[0].userId,
          payers: payersPayload,
          totalAmountCents: totalCents,
          shares: shares
            .filter((s) => s.included)
            .map((s) => ({
              userId: s.userId,
              amountCents: dollarsToCents(s.amount),
            })),
          attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
        };
      } else {
        body = {
          type: "settlement",
          date,
          item: item.trim() || "Settlement",
          notes: notes.trim() || undefined,
          createdById: fromUserId,
          fromUserId,
          toUserId,
          amountCents: dollarsToCents(settlementAmount),
          attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
        };
      }

      const result = await postTransaction(body, confirmed);
      if (result.status === "duplicate") {
        setPendingDuplicate({ match: result.match, attachmentUrls });
        return;
      }

      setPendingDuplicate(null);
      setSuccess(type === "expense" ? "Expense added!" : "Settlement recorded!");
      resetForm();
      router.refresh();

      setTimeout(() => setSuccess(""), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      compressFiles(Array.from(e.target.files!)).then((compressed) =>
        setFiles((prev) => [...prev, ...compressed])
      );
    }
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = Array.from(e.dataTransfer.files).filter(
      (f) => f.type.startsWith("image/") || f.type === "application/pdf"
    );
    if (dropped.length > 0) {
      compressFiles(dropped).then((compressed) =>
        setFiles((prev) => [...prev, ...compressed])
      );
    }
  };

  return (
    <div id={ENTRY_FORM_ID} className="bg-card rounded-xl p-4 md:p-6 overflow-hidden relative scroll-mt-14">
      {/* Corner triangle */}
      <div
        className={`absolute top-0 left-0 w-0 h-0 border-t-[24px] border-r-[24px] border-r-transparent transition-colors ${
          type === "settlement" ? "border-t-corner-settlement" : "border-t-corner-expense"
        }`}
      />
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <h2 className="text-sm font-semibold text-muted uppercase tracking-wider">
          New Entry
        </h2>
        <VoiceEntryButton onParsed={applyVoiceEntry} disabled={isSubmitting} />
      </div>

      {voiceNotes.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3">
          <ul className="space-y-1">
            {voiceNotes.map((w, i) => (
              <li key={i} className="text-[11px] text-amber-400">
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Type Toggle */}
      <div className="flex bg-background rounded-lg p-1 mb-4">
        <button
          onClick={() => setType("expense")}
          className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors ${
            type === "expense"
              ? "bg-accent text-white"
              : "text-muted hover:text-foreground"
          }`}
        >
          Expense
        </button>
        <button
          onClick={() => setType("settlement")}
          className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors ${
            type === "settlement"
              ? "bg-accent text-white"
              : "text-muted hover:text-foreground"
          }`}
        >
          Settlement
        </button>
      </div>

      {/* Common Fields */}
      <div className="space-y-3 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="min-w-0">
            <label className="block text-xs text-muted mb-1">Date</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full max-w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent appearance-none"
            />
          </div>
          <div>
            <label className="block text-xs text-muted mb-1">
              {type === "settlement" ? "Method" : "Item"}
            </label>
            <ItemInput
              value={item}
              onChange={setItem}
              onPick={handlePickItem}
              placeholder={type === "settlement" ? "Cash, e-Transfer..." : "Dinner, movies..."}
              suggest={type === "expense"}
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-muted mb-1">Notes (optional)</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Any extra details..."
            className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent"
          />
        </div>
      </div>

      {/* Expense Fields */}
      {type === "expense" && (
        <div className="space-y-3 mb-4">
          {/* Paid by + Total — single payer mode */}
          {!isMultiPayer && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted mb-1">Paid by</label>
                <select
                  value={primaryPayerId}
                  onChange={(e) =>
                    setPayers((prev) => [{ ...prev[0], userId: Number(e.target.value) }])
                  }
                  className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${primaryPayerId === 0 ? "text-muted" : ""}`}
                >
                  <option value={0} disabled>Select...</option>
                  {USERS.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() =>
                    setPayers((prev) => [
                      { ...prev[0], amount: totalAmount },
                      { id: `payer-${payerIdCounter++}`, userId: 0, amount: "" },
                    ])
                  }
                  className="mt-1.5 text-xs text-accent hover:text-accent/80 transition-colors"
                >
                  + Add payer
                </button>
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">
                  Total amount
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">
                    $
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={totalAmount}
                    onChange={(e) => setTotalAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full bg-background border border-border rounded-lg pl-7 pr-16 py-2 text-sm focus:outline-none focus:border-accent"
                  />
                  <AmountChips value={totalAmount} onChange={setTotalAmount} />
                </div>
              </div>
            </div>
          )}

          {/* Multi-payer mode */}
          {isMultiPayer && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Total amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">
                    $
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={totalAmount}
                    onChange={(e) => setTotalAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full bg-background border border-border rounded-lg pl-7 pr-16 py-2 text-sm focus:outline-none focus:border-accent"
                  />
                  <AmountChips value={totalAmount} onChange={setTotalAmount} />
                </div>
              </div>

              <div>
                <label className="block text-xs text-muted mb-1">Paid by</label>
                <div className="space-y-2">
                  {payers.map((p, i) => {
                    const selectedByOthers = new Set(
                      payers.filter((o) => o.id !== p.id && o.userId > 0).map((o) => o.userId)
                    );
                    return (
                      <div key={p.id} className="flex items-center gap-2">
                        <select
                          value={p.userId}
                          onChange={(e) =>
                            setPayers((prev) =>
                              prev.map((pp) =>
                                pp.id === p.id ? { ...pp, userId: Number(e.target.value) } : pp
                              )
                            )
                          }
                          className={`flex-1 bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${p.userId === 0 ? "text-muted" : ""}`}
                        >
                          <option value={0} disabled>Select...</option>
                          {USERS.map((u) => (
                            <option key={u.id} value={u.id} disabled={selectedByOthers.has(u.id)}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                        <div className="relative flex-1">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted text-xs">
                            $
                          </span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={p.amount}
                            onChange={(e) => {
                              const updated = payers.map((pp) =>
                                pp.id === p.id ? { ...pp, amount: e.target.value } : pp
                              );
                              setPayers(updated);
                              syncTotalFromPayers(updated);
                            }}
                            placeholder="0.00"
                            className="w-full bg-background border border-border rounded-lg pl-5 pr-2 py-2 text-sm focus:outline-none focus:border-accent"
                          />
                        </div>
                        <button
                          onClick={() => {
                            const updated = payers.filter((pp) => pp.id !== p.id);
                            setPayers(updated);
                            if (updated.length > 1) syncTotalFromPayers(updated);
                          }}
                          className="text-muted hover:text-negative text-lg leading-none px-1"
                        >
                          &times;
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between mt-1.5">
                  <button
                    onClick={() =>
                      setPayers((prev) => [
                        ...prev,
                        { id: `payer-${payerIdCounter++}`, userId: 0, amount: "" },
                      ])
                    }
                    className="text-xs text-accent hover:text-accent/80 transition-colors"
                  >
                    + Add payer
                  </button>
                  {totalCents !== 0 && (
                    <span
                      className={`text-xs font-mono ${
                        payersMatch ? "text-positive" : "text-negative"
                      }`}
                    >
                      {centsToDisplay(payersSumCents)} / {centsToDisplay(totalCents)}{" "}
                      {payersMatch ? "\u2713" : "\u2717"}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Split Among */}
          <div>
            <button
              onClick={() => {
                setRestaurantMode((prev) => !prev);
                setShares((prev) =>
                  prev.map((s) => ({ ...s, amount: "" }))
                );
              }}
              className={`w-full mb-2 py-2 text-xs font-medium rounded-lg border transition-colors ${
                restaurantMode
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-border bg-background text-muted hover:border-muted"
              }`}
            >
              {restaurantMode ? "\u2713 " : ""}Restaurant mode
            </button>

            <div className="flex items-center justify-between mb-2">
              <label className="text-xs text-muted">Split among</label>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    setShares((prev) =>
                      prev.map((s) => ({ ...s, included: true }))
                    )
                  }
                  className="px-3 py-1.5 text-xs font-medium text-accent bg-accent/10 rounded-md hover:bg-accent/20 active:bg-accent/30 transition-colors"
                >
                  All
                </button>
                <button
                  onClick={() => {
                    setShares((prev) =>
                      prev.map((s) => ({ ...s, included: false, amount: "" }))
                    );
                    setPretaxAmounts({});
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-muted bg-background rounded-md hover:bg-card-hover active:bg-border transition-colors"
                >
                  None
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {shares.map((s) => {
                const user = USERS.find((u) => u.id === s.userId)!;
                return (
                  <div key={s.userId} className="flex items-center gap-2">
                    <button
                      onClick={() => toggleShare(s.userId)}
                      className={`w-6 h-6 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${
                        s.included
                          ? "border-accent bg-accent"
                          : "border-border bg-background"
                      }`}
                    >
                      {s.included && (
                        <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </button>
                    <div
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: user.color }}
                    />
                    <span className="text-sm w-16 truncate">{user.name}</span>
                    {s.included && restaurantMode && (
                      <div className="relative flex-1">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted text-xs">
                          $
                        </span>
                        <input
                          type="text"
                          inputMode="text"
                          value={pretaxAmounts[s.userId] || ""}
                          onChange={(e) => setPretaxAmount(s.userId, e.target.value)}
                          placeholder="Before tax/tip"
                          className="w-full bg-background border border-border rounded-md pl-5 pr-2 py-1.5 text-xs focus:outline-none focus:border-accent"
                        />
                      </div>
                    )}
                    {s.included && restaurantMode && s.amount && (
                      <span className="text-xs text-muted shrink-0">
                        = {centsToDisplay(dollarsToCents(s.amount))}
                      </span>
                    )}
                    {s.included && !restaurantMode && (
                      <div className="relative flex-1">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted text-xs">
                          $
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={s.amount}
                          onChange={(e) =>
                            setShareAmount(s.userId, e.target.value)
                          }
                          placeholder="0.00"
                          className="w-full bg-background border border-border rounded-md pl-5 pr-2 py-1.5 text-xs focus:outline-none focus:border-accent"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Split buttons + validation */}
            <div className="flex items-center justify-between mt-3">
              <div className="flex gap-2">
                {!restaurantMode && (
                  <button
                    onClick={handleSplitEvenly}
                    disabled={includedCount === 0 || totalCents === 0}
                    className="px-3 py-1.5 text-xs font-medium text-accent bg-accent/10 rounded-md hover:bg-accent/20 active:bg-accent/30 transition-colors disabled:text-muted disabled:bg-background disabled:opacity-50"
                  >
                    Split evenly ({includedCount})
                  </button>
                )}
                {restaurantMode && (
                  <button
                    onClick={handleRestaurantSplit}
                    disabled={!canCalculateRestaurant}
                    className="px-3 py-1.5 text-xs font-medium text-accent bg-accent/10 rounded-md hover:bg-accent/20 active:bg-accent/30 transition-colors disabled:text-muted disabled:bg-background disabled:opacity-50"
                  >
                    Calculate split
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {isNegative && includedCount > 0 && (
                  <span className="text-[11px] text-amber-400">Negative — rebate/refund</span>
                )}
                {totalCents !== 0 && includedCount > 0 && (
                  <span
                    className={`text-xs font-mono ${
                      sharesMatch ? "text-positive" : "text-negative"
                    }`}
                  >
                    {centsToDisplay(sharesSumCents)} / {centsToDisplay(totalCents)}{" "}
                    {sharesMatch ? "\u2713" : "\u2717"}
                  </span>
                )}
              </div>
            </div>
            {restaurantMode && pretaxTotal > 0 && totalCents > 0 && (
              <div className="text-xs text-muted mt-1">
                Subtotal: {centsToDisplay(pretaxTotal)} &rarr; Total: {centsToDisplay(totalCents)} ({((totalCents / pretaxTotal - 1) * 100).toFixed(1)}% tax/tip)
              </div>
            )}
          </div>
        </div>
      )}

      {/* Settlement Fields */}
      {type === "settlement" && (
        <div className="space-y-3 mb-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-muted mb-1">
                From
              </label>
              <select
                value={fromUserId}
                onChange={(e) => setFromUserId(Number(e.target.value))}
                className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${fromUserId === 0 ? "text-muted" : ""}`}
              >
                <option value={0} disabled>Select...</option>
                {USERS.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">
                To
              </label>
              <select
                value={toUserId}
                onChange={(e) => setToUserId(Number(e.target.value))}
                className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${toUserId === 0 ? "text-muted" : ""}`}
              >
                <option value={0} disabled>Select...</option>
                {USERS.filter((u) => u.id !== fromUserId).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs text-muted mb-1">Amount</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">
                $
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={settlementAmount}
                onChange={(e) => setSettlementAmount(e.target.value)}
                placeholder="0.00"
                className="w-full bg-background border border-border rounded-lg pl-7 pr-3 py-2 text-sm focus:outline-none focus:border-accent"
              />
            </div>
          </div>
        </div>
      )}

      {/* File Upload */}
      <div className="mb-4">
        <label className="block text-xs text-muted mb-1">
          Receipt / photo (optional)
        </label>
        <label
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex items-center justify-center w-full h-20 border-2 border-dashed rounded-lg cursor-pointer transition-colors ${
            isDragging
              ? "border-accent bg-accent/10"
              : "border-border hover:border-accent/50"
          }`}
        >
          <div className="text-center">
            <svg className="w-5 h-5 mx-auto text-muted mb-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <span className="text-xs text-muted">Tap, paste, or drag photos</span>
          </div>
          <input
            type="file"
            accept="image/*,.pdf"
            multiple
            onChange={handleFileChange}
            className="hidden"
          />
        </label>
        {files.length > 0 && (
          <div className="flex gap-2 mt-2 flex-wrap">
            {files.map((f, i) => (
              <div
                key={i}
                className="flex items-center gap-1 bg-background rounded-md px-2 py-1 text-xs"
              >
                <span className="truncate max-w-[100px]">{f.name}</span>
                <button
                  onClick={() => removeFile(i)}
                  className="text-muted hover:text-negative"
                >
                  &times;
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Error / Success */}
      {error && (
        <div className="text-negative text-sm mb-3 bg-negative/10 rounded-lg px-3 py-2">
          {error}
        </div>
      )}
      {success && (
        <div className="text-positive text-sm mb-3 bg-positive/10 rounded-lg px-3 py-2">
          {success}
        </div>
      )}

      {/* Submit */}
      {pendingDuplicate ? (
        <DuplicatePrompt
          match={pendingDuplicate.match}
          busy={isSubmitting}
          onConfirm={() => handleSubmit(true)}
          onCancel={() => setPendingDuplicate(null)}
        />
      ) : (
        <button
          onClick={() => handleSubmit()}
          disabled={!canSubmit || isSubmitting}
          className="w-full py-3 bg-accent text-white font-medium rounded-lg transition-colors hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {isSubmitting
            ? "Submitting..."
            : type === "expense"
            ? "Add expense"
            : "Record settlement"}
        </button>
      )}
    </div>
  );
}
