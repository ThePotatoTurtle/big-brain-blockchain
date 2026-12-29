"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import NextImage from "next/image";
import { USERS } from "@/lib/users";
import { todayString, centsToDisplay } from "@/lib/utils";
import { computeProRataShares, formatReceiptNotes, validReceiptPrice } from "@/lib/receipt";
import { toMinorUnits, formatMoney, type TripConfig, type TripCurrency } from "@/lib/trips";
import type { CreateTransactionRequest } from "@/lib/types";
import AmountChips from "./AmountChips";
import DuplicatePrompt, { postTransaction } from "./DuplicatePrompt";
import type { PossibleDuplicate } from "@/lib/duplicates";

const CAD_DEFAULT: TripCurrency = { code: "CAD", symbol: "$", decimals: 2 };

type Phase = "upload" | "scanning" | "edit" | "submitting" | "done";

interface ReceiptItem {
  description: string;
  quantity: number;
  unitPrice: string;
  totalPrice: string;
  assignedUserIds: number[];
  /** Fields the scanner couldn't read reliably: blank and outlined until edited. */
  unclear?: UnclearItemField[];
  /** The scanner's hint for those fields, e.g. "price is 19.50 or 10.50". */
  unclearNote?: string;
}

type UnclearItemField = "description" | "quantity" | "totalPrice";

const UNCLEAR_FIELD_LABELS: Record<UnclearItemField, string> = {
  description: "name",
  quantity: "quantity",
  totalPrice: "price",
};

interface PayerEntry {
  id: string;
  userId: number;
  amount: string;
}

let payerIdCounter = 0;

/** Compress large images (esp. PNG clipboard pastes) to JPEG ≤ 4MB */
function compressImage(file: File, maxBytes = 4 * 1024 * 1024): Promise<File> {
  return new Promise((resolve) => {
    // Skip if already small enough or not an image
    if (file.size <= maxBytes) {
      resolve(file);
      return;
    }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      // Scale down if very large dimensions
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
              file.name.replace(/\.\w+$/, ".jpg") || "receipt.jpg",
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
      resolve(file); // fallback to original
    };
    img.src = url;
  });
}

export default function ReceiptForm({
  trip,
  onCreated,
}: {
  /** When set, the scanner posts trip entries (currency/category/method, trip members). */
  trip?: TripConfig;
  onCreated?: () => void;
} = {}) {
  const router = useRouter();
  const members = trip ? USERS.filter((u) => trip.memberIds.includes(u.id)) : [...USERS];
  const [phase, setPhase] = useState<Phase>("upload");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  // Set while the "possible duplicate" question is showing. Keeps the upload
  // result so confirming doesn't upload the receipt a second time.
  const [pendingDuplicate, setPendingDuplicate] = useState<{
    match: PossibleDuplicate;
    attachmentUrls: { fileUrl: string; fileName: string }[];
    uploadWarning: string;
  } | null>(null);

  // Currency (trips can toggle; main ledger is CAD)
  const [currencyCode, setCurrencyCode] = useState(trip?.currencies[0]?.code ?? "CAD");
  const currencyDef: TripCurrency =
    trip?.currencies.find((c) => c.code === currencyCode) ?? CAD_DEFAULT;
  const toMinor = (v: string | number) => toMinorUnits(v, currencyDef.decimals);
  const fmt = (n: number) => (trip ? formatMoney(n, currencyDef) : centsToDisplay(n));

  // Trip-only fields
  const [category, setCategory] = useState("");
  const [method, setMethod] = useState("");
  const [methodOther, setMethodOther] = useState("");

  // Receipt file
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  useEffect(() => () => {
    if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
  }, [receiptPreviewUrl]);

  // Header fields
  const [date, setDate] = useState(todayString());
  const [item, setItem] = useState("");
  const [notes, setNotes] = useState("");
  const [totalAmount, setTotalAmount] = useState("");

  // Multi-payer
  const [payers, setPayers] = useState<PayerEntry[]>([
    { id: `payer-${payerIdCounter++}`, userId: 0, amount: "" },
  ]);
  const isMultiPayer = payers.length > 1;
  const primaryPayerId = payers[0]?.userId ?? 0;

  const syncTotalFromPayers = (updatedPayers: PayerEntry[]) => {
    const sum = updatedPayers.reduce((s, p) => s + toMinor(p.amount), 0);
    setTotalAmount(
      sum > 0 ? (sum / Math.pow(10, currencyDef.decimals)).toFixed(currencyDef.decimals) : ""
    );
  };

  // Items
  const [items, setItems] = useState<ReceiptItem[]>([]);
  // Header fields (restaurant name, date) the scanner couldn't read
  const [unclearHeader, setUnclearHeader] = useState<{ fields: ("item" | "date")[]; note: string }>({
    fields: [],
    note: "",
  });
  const clearHeaderFlag = (field: "item" | "date") =>
    setUnclearHeader((h) =>
      h.fields.includes(field) ? { ...h, fields: h.fields.filter((f) => f !== field) } : h
    );

  // Computed shares
  const totalCents = toMinor(totalAmount);
  const itemsSubtotalCents = items.reduce(
    (s, it) => s + toMinor(it.totalPrice),
    0
  );

  const computedShares = useMemo(() => {
    return computeProRataShares({
      items: items.map((it) => ({
        totalPriceCents: toMinorUnits(it.totalPrice, currencyDef.decimals),
        assignedUserIds: it.assignedUserIds,
      })),
      totalAmountCents: totalCents,
      primaryPayerUserId: primaryPayerId,
    });
  }, [items, totalCents, primaryPayerId, currencyDef.decimals]);

  const sharesSumCents = computedShares.reduce((s, sh) => s + sh.amountCents, 0);
  const sharesMatch = totalCents > 0 && sharesSumCents === totalCents;
  const assignedItemCount = items.filter((it) => it.assignedUserIds.length > 0).length;
  const unassignedCount = items.length - assignedItemCount;

  // Multi-payer validation
  const payerUserIds = new Set(payers.map((p) => p.userId));
  const allPayersSelected = payers.every((p) => p.userId > 0);
  const noDuplicatePayers =
    payerUserIds.size === payers.length || payers.some((p) => p.userId === 0);
  const payersSumCents = isMultiPayer
    ? payers.reduce((sum, p) => sum + toMinor(p.amount), 0)
    : totalCents;
  const payersMatch = isMultiPayer
    ? totalCents > 0 && payersSumCents === totalCents && payers.every((p) => toMinor(p.amount) > 0)
    : true;

  // Trips allow self-entries (payer is the only person assigned)
  const hasOtherThanPayer =
    !!trip ||
    computedShares.some((s) => !payerUserIds.has(s.userId));

  // What the scanner left blank and the person hasn't filled in yet
  const unclearList = [
    ...unclearHeader.fields.map((f) => ({
      label: f === "date" ? "Date" : "Merchant name",
      note: unclearHeader.note,
    })),
    ...items.flatMap((it, i) =>
      it.unclear?.length
        ? [
            {
              label: `Item ${i + 1}${it.description ? ` (${it.description})` : ""}: ${it.unclear
                .map((f) => UNCLEAR_FIELD_LABELS[f])
                .join(", ")}`,
              note: it.unclearNote ?? "",
            },
          ]
        : []
    ),
  ];
  // A blank price would silently count as zero, so it has to be filled in
  const priceStillUnclear = items.some((it) => !validReceiptPrice(it.totalPrice, currencyDef.decimals));

  const canSubmit =
    phase === "edit" &&
    item.trim() !== "" &&
    date !== "" &&
    allPayersSelected &&
    noDuplicatePayers &&
    payersMatch &&
    totalCents > 0 &&
    assignedItemCount > 0 &&
    hasOtherThanPayer &&
    sharesMatch &&
    !priceStillUnclear &&
    (!trip || category !== "");

  // Drag state
  const [isDragging, setIsDragging] = useState(false);

  // Paste from clipboard (global listener during upload phase)
  useEffect(() => {
    if (phase !== "upload") return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      const imageItem = items.find((it) => it.type.startsWith("image/"));
      if (imageItem) {
        e.preventDefault();
        const file = imageItem.getAsFile();
        if (file) acceptReceiptFile(file);
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [phase]);

  // --- Handlers ---

  const acceptReceiptFile = async (file: File) => {
    if (file.size > 25 * 1024 * 1024) {
      setError("Image too large (max 25MB)");
      return;
    }
    // Compress large images (clipboard PNGs can be huge)
    const compressed = await compressImage(file);
    setReceiptFile(compressed);
    setReceiptPreviewUrl(URL.createObjectURL(compressed));
    setError("");
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) acceptReceiptFile(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = Array.from(e.dataTransfer.files).find((f) =>
      f.type.startsWith("image/")
    );
    if (file) acceptReceiptFile(file);
  };

  const handleScan = async () => {
    if (!receiptFile) return;
    setPhase("scanning");
    setError("");

    try {
      const formData = new FormData();
      formData.append("file", receiptFile);

      const res = await fetch("/api/receipt-scan", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        let msg = "Scan failed";
        try {
          const data = await res.json();
          msg = data.error || msg;
        } catch {
          const text = await res.text().catch(() => "");
          if (res.status === 413 || text.toLowerCase().includes("too large")) {
            msg = "Image too large for scanning. Try a smaller photo.";
          }
        }
        throw new Error(msg);
      }

      const data = await res.json();

      // Populate fields from OCR. Anything the scanner flagged as unclear is
      // left blank for the person to fill in rather than guessed.
      const headerFlags: string[] = data.unclearFields ?? [];
      const headerUnclear: ("item" | "date")[] = [];
      if (headerFlags.includes("supplierName")) headerUnclear.push("item");
      else if (data.supplierName) setItem(data.supplierName);
      if (headerFlags.includes("date")) {
        headerUnclear.push("date");
        setDate("");
      } else if (data.date) setDate(data.date);
      setUnclearHeader({ fields: headerUnclear, note: data.unclearNote ?? "" });
      // Don't auto-fill total — receipts don't include tip

      // Populate items
      const scannedItems: ReceiptItem[] = (data.lineItems ?? []).map(
        (li: {
          description: string | null;
          quantity: number | null;
          unitPrice: number | null;
          totalAmount: number | null;
          unclearFields?: string[];
          unclearNote?: string | null;
        }) => {
          const flagged = li.unclearFields ?? [];
          const qtyUnclear = flagged.includes("quantity");
          const qty = li.quantity || 1;
          // With the quantity unknown, a total can't be derived from the unit price or vice versa
          const total: number | null =
            li.totalAmount ?? (li.unitPrice != null && !qtyUnclear && !flagged.includes("totalAmount") ? li.unitPrice * qty : null);
          const unit: number | null =
            li.unitPrice ?? (total != null && !qtyUnclear && !flagged.includes("unitPrice") ? total / qty : null);

          const unclear: UnclearItemField[] = [];
          if (flagged.includes("description")) unclear.push("description");
          if (qtyUnclear) unclear.push("quantity");
          if (total == null) unclear.push("totalPrice");

          return {
            description: flagged.includes("description") ? "" : li.description || "Item",
            quantity: qty,
            unitPrice: unit != null ? unit.toFixed(2) : "",
            totalPrice: total != null ? total.toFixed(2) : "",
            assignedUserIds: [],
            unclear,
            unclearNote: unclear.length > 0 ? (li.unclearNote ?? "") : "",
          };
        }
      );

      setItems(scannedItems.length > 0 ? scannedItems : [emptyItem()]);
      setPhase("edit");
    } catch (err) {
      setError(
        (err instanceof Error ? err.message : "Scan failed") +
          ". You can add items manually."
      );
      setItems([emptyItem()]);
      setPhase("edit");
    }
  };

  const handleSkipScan = () => {
    setItems([emptyItem()]);
    setPhase("edit");
  };

  const emptyItem = (): ReceiptItem => ({
    description: "",
    quantity: 1,
    unitPrice: "",
    totalPrice: "",
    assignedUserIds: [],
  });

  const updateItem = (idx: number, patch: Partial<ReceiptItem>) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const updated = { ...it, ...patch };
        // Editing a field the scanner flagged resolves that flag
        const stillUnclear = (it.unclear ?? []).filter((f) => !(f in patch));
        updated.unclear = stillUnclear;
        // Auto-compute totalPrice from qty * unit if unitPrice changed or qty changed.
        // Skipped while the quantity is still unknown, so a known total isn't overwritten.
        if (
          ("unitPrice" in patch || "quantity" in patch) &&
          !("totalPrice" in patch) &&
          !stillUnclear.includes("quantity")
        ) {
          const unit = toMinor(updated.unitPrice);
          const total = unit * updated.quantity;
          if (validReceiptPrice(updated.unitPrice, currencyDef.decimals)) {
            updated.totalPrice = (total / Math.pow(10, currencyDef.decimals)).toFixed(
              currencyDef.decimals
            );
            updated.unclear = stillUnclear.filter((f) => f !== "totalPrice");
          }
        }
        return updated;
      })
    );
  };

  const removeItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const addItem = () => {
    setItems((prev) => [...prev, emptyItem()]);
  };

  const toggleUserOnItem = (itemIdx: number, userId: number) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== itemIdx) return it;
        const ids = new Set(it.assignedUserIds);
        if (ids.has(userId)) ids.delete(userId);
        else ids.add(userId);
        return { ...it, assignedUserIds: Array.from(ids) };
      })
    );
  };

  const setAllUsersOnItem = (itemIdx: number) => {
    setItems((prev) =>
      prev.map((it, i) =>
        i === itemIdx
          ? { ...it, assignedUserIds: members.map((u) => u.id) }
          : it
      )
    );
  };

  const clearUsersOnItem = (itemIdx: number) => {
    setItems((prev) =>
      prev.map((it, i) =>
        i === itemIdx ? { ...it, assignedUserIds: [] } : it
      )
    );
  };

  const handleSubmit = async (confirmed = false) => {
    if (!canSubmit) return;
    setPhase("submitting");
    setError("");

    try {
      // Upload receipt file if present (non-blocking: expense still created if upload fails)
      const uploaded = confirmed ? pendingDuplicate : null;
      let attachmentUrls: { fileUrl: string; fileName: string }[] =
        uploaded?.attachmentUrls ?? [];
      let uploadWarning = uploaded?.uploadWarning ?? "";
      if (receiptFile && !uploaded) {
        try {
          const uploadForm = new FormData();
          uploadForm.append("files", receiptFile);
          const uploadRes = await fetch("/api/upload", {
            method: "POST",
            body: uploadForm,
          });
          if (!uploadRes.ok) {
            const uploadErr = await uploadRes.json().catch(() => ({}));
            const detail = uploadErr.error || `status ${uploadRes.status}`;
            console.error("Receipt upload failed:", detail);
            uploadWarning = ` (receipt image not saved: ${detail})`;
          } else {
            const uploadData = await uploadRes.json();
            attachmentUrls = uploadData.files;
          }
        } catch (uploadErr) {
          const detail = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
          console.error("Receipt upload error:", detail);
          uploadWarning = ` (receipt image not saved: ${detail})`;
        }
      }

      // Format notes
      const formattedNotes = formatReceiptNotes(
        items,
        computedShares,
        itemsSubtotalCents,
        totalCents,
        notes.trim() || undefined,
        trip ? currencyDef : undefined
      );

      // Build payers payload
      const payersPayload = isMultiPayer
        ? payers.map((p) => ({
            userId: p.userId,
            amountCents: toMinor(p.amount),
          }))
        : [{ userId: primaryPayerId, amountCents: totalCents }];

      const body: CreateTransactionRequest = {
        type: "expense",
        date,
        item: item.trim(),
        notes: formattedNotes,
        createdById: payers[0].userId,
        payers: payersPayload,
        totalAmountCents: totalCents,
        shares: computedShares.map((s) => ({
          userId: s.userId,
          amountCents: s.amountCents,
        })),
        attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
        ...(trip
          ? {
              tripId: trip.slug,
              currency: currencyDef.code,
              category,
              paymentMethod:
                (method === "Other" ? methodOther.trim() : method) || undefined,
            }
          : {}),
      };

      const result = await postTransaction(body, confirmed);
      if (result.status === "duplicate") {
        setPendingDuplicate({ match: result.match, attachmentUrls, uploadWarning });
        setPhase("edit");
        return;
      }

      setPendingDuplicate(null);
      setSuccess("Expense added!" + uploadWarning);
      setPhase("done");
      router.refresh();
      onCreated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setPhase("edit");
    }
  };

  const resetForm = () => {
    setPhase("upload");
    setReceiptFile(null);
    setReceiptPreviewUrl(null);
    setDate(todayString());
    setItem("");
    setNotes("");
    setTotalAmount("");
    setPayers([{ id: `payer-${payerIdCounter++}`, userId: 0, amount: "" }]);
    setItems([]);
    setUnclearHeader({ fields: [], note: "" });
    setCategory("");
    setMethod("");
    setMethodOther("");
    setError("");
    setSuccess("");
    setPendingDuplicate(null);
  };

  // --- Render ---

  return (
    <div className="space-y-4">
      <h2 className="text-sm font-semibold text-muted uppercase tracking-wider">
        Receipt Scanner
      </h2>

      {/* Upload Phase */}
      {phase === "upload" && (
        <div className="bg-card rounded-xl p-4 md:p-6 space-y-4">
          <label
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center w-full h-40 border-2 border-dashed rounded-lg cursor-pointer transition-colors ${
              isDragging
                ? "border-accent bg-accent/10"
                : "border-border hover:border-accent/50"
            }`}
          >
            {receiptPreviewUrl ? (
              <NextImage unoptimized width={144} height={144}
                src={receiptPreviewUrl}
                alt="Receipt preview"
                className="h-full w-auto max-h-36 object-contain rounded"
              />
            ) : (
              <div className="text-center">
                <svg
                  className="w-8 h-8 mx-auto text-muted mb-2"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"
                  />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"
                  />
                </svg>
                <span className="text-sm text-muted">
                  Tap, paste, or drag receipt here
                </span>
              </div>
            )}
            <input
              type="file"
              accept="image/*"
              onChange={handleFileSelect}
              className="hidden"
            />
          </label>

          {error && (
            <div className="text-negative text-sm bg-negative/10 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            onClick={handleScan}
            disabled={!receiptFile}
            className="w-full py-3 bg-accent text-white font-medium rounded-lg transition-colors hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Scan receipt
          </button>

          <button
            onClick={handleSkipScan}
            className="w-full py-2 text-sm text-accent hover:text-accent/80 transition-colors"
          >
            Skip scan, enter items manually
          </button>
        </div>
      )}

      {/* Scanning Phase */}
      {phase === "scanning" && (
        <div className="bg-card rounded-xl p-6 flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-muted">Scanning receipt...</p>
        </div>
      )}

      {/* Edit Phase */}
      {(phase === "edit" || phase === "submitting") && (
        <div className="bg-card rounded-xl p-4 md:p-6 space-y-4">
          {/* Receipt thumbnail */}
          {receiptPreviewUrl && (
            <div className="flex justify-end">
              <NextImage unoptimized width={64} height={64}
                src={receiptPreviewUrl}
                alt="Receipt"
                className="h-16 w-auto rounded border border-border object-contain cursor-pointer hover:opacity-80"
                onClick={() => window.open(receiptPreviewUrl, "_blank")}
              />
            </div>
          )}

          {/* Fields the scanner couldn't read reliably */}
          {unclearList.length > 0 && (
            <div className="bg-amber-500/10 border border-amber-500/40 rounded-lg px-3 py-2 space-y-1">
              <p className="text-sm text-amber-400 font-medium">
                {unclearList.length === 1
                  ? "1 field needs your input"
                  : `${unclearList.length} fields need your input`}
              </p>
              <p className="text-xs text-muted">
                The scanner couldn&apos;t read {unclearList.length === 1 ? "it" : "them"} reliably, so{" "}
                {unclearList.length === 1 ? "it's" : "they're"} left blank and outlined below. Everything
                else was read with confidence.
              </p>
              <ul className="text-xs text-foreground space-y-0.5 pt-0.5">
                {unclearList.map((u, i) => (
                  <li key={i}>
                    {u.label}
                    {u.note && <span className="text-muted"> ({u.note})</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Basic info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="min-w-0">
              <label className="block text-xs text-muted mb-1">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  clearHeaderFlag("date");
                }}
                className={`w-full max-w-full bg-background border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent appearance-none ${
                  unclearHeader.fields.includes("date") ? "border-amber-500" : "border-border"
                }`}
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">
                Merchant or description
              </label>
              <input
                type="text"
                value={item}
                onChange={(e) => {
                  setItem(e.target.value);
                  clearHeaderFlag("item");
                }}
                placeholder="Store or restaurant name"
                className={`w-full bg-background border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${
                  unclearHeader.fields.includes("item") ? "border-amber-500" : "border-border"
                }`}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-muted mb-1">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Any extra details..."
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent"
            />
          </div>

          {/* Trip fields: currency, category, payment method */}
          {trip && (
            <>
              <div className="flex bg-background rounded-lg p-1">
                {trip.currencies.map((c) => (
                  <button
                    key={c.code}
                    onClick={() => setCurrencyCode(c.code)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      currencyCode === c.code
                        ? "bg-accent/20 text-accent"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {c.symbol} {c.code}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${category === "" ? "text-muted" : ""}`}
                  >
                    <option value="" disabled>
                      Select...
                    </option>
                    {trip.categories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">
                    Payment method (optional)
                  </label>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                    className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${method === "" ? "text-muted" : ""}`}
                  >
                    <option value="">None</option>
                    {trip.paymentMethods.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  {method === "Other" && (
                    <input
                      type="text"
                      value={methodOther}
                      onChange={(e) => setMethodOther(e.target.value)}
                      placeholder="Fill in method..."
                      className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent mt-1.5"
                    />
                  )}
                </div>
              </div>
            </>
          )}

          {/* Paid by + Total */}
          {!isMultiPayer && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-muted mb-1">
                  Paid by
                </label>
                <select
                  value={primaryPayerId}
                  onChange={(e) =>
                    setPayers((prev) => [
                      { ...prev[0], userId: Number(e.target.value) },
                    ])
                  }
                  className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${primaryPayerId === 0 ? "text-muted" : ""}`}
                >
                  <option value={0} disabled>
                    Select...
                  </option>
                  {members.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() =>
                    setPayers((prev) => [
                      { ...prev[0], amount: totalAmount },
                      {
                        id: `payer-${payerIdCounter++}`,
                        userId: 0,
                        amount: "",
                      },
                    ])
                  }
                  className="mt-1.5 text-xs text-accent hover:text-accent/80 transition-colors"
                >
                  + Add payer
                </button>
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">
                  Total amount (incl. tax/tip)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">
                    {currencyDef.symbol}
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

          {isMultiPayer && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">
                  Total amount (incl. tax/tip)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">
                    {currencyDef.symbol}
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
                <label className="block text-xs text-muted mb-1">
                  Paid by
                </label>
                <div className="space-y-2">
                  {payers.map((p) => {
                    const selectedByOthers = new Set(
                      payers
                        .filter((o) => o.id !== p.id && o.userId > 0)
                        .map((o) => o.userId)
                    );
                    return (
                      <div key={p.id} className="flex items-center gap-2">
                        <select
                          value={p.userId}
                          onChange={(e) =>
                            setPayers((prev) =>
                              prev.map((pp) =>
                                pp.id === p.id
                                  ? { ...pp, userId: Number(e.target.value) }
                                  : pp
                              )
                            )
                          }
                          className={`flex-1 bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${p.userId === 0 ? "text-muted" : ""}`}
                        >
                          <option value={0} disabled>
                            Select...
                          </option>
                          {members.map((u) => (
                            <option
                              key={u.id}
                              value={u.id}
                              disabled={selectedByOthers.has(u.id)}
                            >
                              {u.name}
                            </option>
                          ))}
                        </select>
                        <div className="relative flex-1">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted text-xs">
                            {currencyDef.symbol}
                          </span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={p.amount}
                            onChange={(e) => {
                              const updated = payers.map((pp) =>
                                pp.id === p.id
                                  ? { ...pp, amount: e.target.value }
                                  : pp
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
                            const updated = payers.filter(
                              (pp) => pp.id !== p.id
                            );
                            setPayers(updated);
                            if (updated.length > 1)
                              syncTotalFromPayers(updated);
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
                        {
                          id: `payer-${payerIdCounter++}`,
                          userId: 0,
                          amount: "",
                        },
                      ])
                    }
                    className="text-xs text-accent hover:text-accent/80 transition-colors"
                  >
                    + Add payer
                  </button>
                  {totalCents > 0 && (
                    <span
                      className={`text-xs font-mono ${payersMatch ? "text-positive" : "text-negative"}`}
                    >
                      {fmt(payersSumCents)} /{" "}
                      {fmt(totalCents)}{" "}
                      {payersMatch ? "\u2713" : "\u2717"}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Items */}
          <div>
            <label className="block text-xs text-muted mb-2">
              Items
            </label>
            <div className="space-y-3">
              {items.map((it, idx) => (
                <ReceiptItemRow
                  key={idx}
                  item={it}
                  members={members}
                  symbol={currencyDef.symbol}
                  decimals={currencyDef.decimals}
                  onUpdate={(patch) => updateItem(idx, patch)}
                  onRemove={() => removeItem(idx)}
                  onToggleUser={(uid) => toggleUserOnItem(idx, uid)}
                  onSetAll={() => setAllUsersOnItem(idx)}
                  onClearAll={() => clearUsersOnItem(idx)}
                />
              ))}
            </div>
            <button
              onClick={addItem}
              className="mt-2 text-xs text-accent hover:text-accent/80 transition-colors"
            >
              + Add item
            </button>
            {items.length > 0 && (
              <div className="mt-2 text-xs text-muted text-right">
                Subtotal: {fmt(itemsSubtotalCents)}
                {itemsSubtotalCents > 0 &&
                  totalCents > 0 &&
                  totalCents !== itemsSubtotalCents && (
                    <span>
                      {" "}
                      ({((totalCents / itemsSubtotalCents - 1) * 100).toFixed(1)}
                      % tax/tip)
                    </span>
                  )}
              </div>
            )}
            {unassignedCount > 0 && (
              <div className="mt-1 text-xs text-amber-400">
                {unassignedCount} unassigned · Full bill split by assigned items
              </div>
            )}
          </div>

          {/* Split summary */}
          {computedShares.length > 0 && (
            <div>
              <label className="block text-xs text-muted mb-2">
                Split Summary
              </label>
              <div className="bg-background rounded-lg p-3 space-y-1.5">
                {computedShares.map((s) => {
                  const user = USERS.find((u) => u.id === s.userId);
                  return (
                    <div
                      key={s.userId}
                      className="flex items-center justify-between text-sm"
                    >
                      <div className="flex items-center gap-2">
                        <div
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: user?.color }}
                        />
                        <span>{user?.name}</span>
                      </div>
                      <span className="font-mono">
                        {fmt(s.amountCents)}
                      </span>
                    </div>
                  );
                })}
                <div className="border-t border-border pt-1.5 flex items-center justify-between text-xs">
                  <span className="text-muted">Total</span>
                  <span
                    className={`font-mono ${sharesMatch ? "text-positive" : "text-negative"}`}
                  >
                    {fmt(sharesSumCents)} /{" "}
                    {fmt(totalCents)}{" "}
                    {sharesMatch ? "\u2713" : "\u2717"}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Error / Success */}
          {error && (
            <div className="text-negative text-sm bg-negative/10 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          {/* Submit */}
          {pendingDuplicate ? (
            <DuplicatePrompt
              match={pendingDuplicate.match}
              busy={phase !== "edit"}
              onConfirm={() => handleSubmit(true)}
              onCancel={() => setPendingDuplicate(null)}
            />
          ) : (
            <button
              onClick={() => handleSubmit()}
              disabled={!canSubmit}
              className="w-full py-3 bg-accent text-white font-medium rounded-lg transition-colors hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {phase !== "edit" ? "Submitting..." : "Add expense"}
            </button>
          )}
        </div>
      )}

      {/* Done Phase */}
      {phase === "done" && (
        <div className="bg-card rounded-xl p-6 text-center space-y-4">
          {success && (
            <div className="text-positive text-sm bg-positive/10 rounded-lg px-3 py-2">
              {success}
            </div>
          )}
          <button
            onClick={resetForm}
            className="px-6 py-2 bg-accent text-white font-medium rounded-lg transition-colors hover:bg-accent/90"
          >
            Scan another receipt
          </button>
        </div>
      )}
    </div>
  );
}

// --- Item Row Component ---

export { ReceiptItemRow };
export type { ReceiptItem };

function ReceiptItemRow({
  item,
  onUpdate,
  onRemove,
  onToggleUser,
  onSetAll,
  onClearAll,
  members = [...USERS],
  symbol = "$",
  decimals = 2,
}: {
  item: ReceiptItem;
  onUpdate: (patch: Partial<ReceiptItem>) => void;
  onRemove: () => void;
  onToggleUser: (userId: number) => void;
  onSetAll: () => void;
  onClearAll: () => void;
  members?: { id: number; name: string; color: string }[];
  symbol?: string;
  decimals?: number;
}) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  // Open upward when there isn't room below. The menu is absolutely positioned,
  // so it adds no document height — on the last item it would render past the
  // end of the page with nothing to scroll to (iOS just rubber-bands back).
  const [dropUp, setDropUp] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const toggleDropdown = () => {
    if (!dropdownOpen && dropdownRef.current) {
      const rect = dropdownRef.current.getBoundingClientRect();
      // The mobile bottom nav is fixed and overlays the last ~80px
      const spaceBelow = window.innerHeight - rect.bottom - 80;
      const needed = Math.min(members.length * 30 + 44, 280);
      setDropUp(spaceBelow < needed && rect.top > spaceBelow);
    }
    setDropdownOpen((v) => !v);
  };

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    if (dropdownOpen) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [dropdownOpen]);

  const assignedNames = item.assignedUserIds
    .map((id) => members.find((u) => u.id === id)?.name)
    .filter(Boolean);
  const label =
    assignedNames.length === 0
      ? "Assign..."
      : assignedNames.length === members.length
        ? "All"
        : assignedNames.join(", ");

  // Outline the fields the scanner left blank until the person fills them in
  const unclear = item.unclear ?? [];
  const borderFor = (field: UnclearItemField) =>
    unclear.includes(field) || (field === "totalPrice" && !validReceiptPrice(item.totalPrice, decimals))
      ? "border-amber-500" : "border-border";

  return (
    <div className="bg-background rounded-lg p-3 space-y-2">
      {/* Row 1: description + remove */}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={item.description}
          onChange={(e) => onUpdate({ description: e.target.value })}
          placeholder="Item name"
          className={`flex-1 bg-card border ${borderFor("description")} rounded-md px-2 py-1.5 text-sm focus:outline-none focus:border-accent`}
        />
        <button
          onClick={onRemove}
          className="text-muted hover:text-negative text-lg leading-none px-1 shrink-0"
        >
          &times;
        </button>
      </div>

      {/* Row 2: qty x unit = total */}
      <div className="flex items-center gap-1.5 text-xs">
        <input
          type="number"
          min={1}
          value={unclear.includes("quantity") ? "" : item.quantity}
          placeholder="?"
          onChange={(e) =>
            onUpdate({ quantity: Math.max(1, parseInt(e.target.value) || 1) })
          }
          className={`w-12 bg-card border ${borderFor("quantity")} rounded-md px-1.5 py-1.5 text-xs text-center focus:outline-none focus:border-accent`}
        />
        <span className="text-muted">&times;</span>
        <div className="relative flex-1">
          <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-muted text-xs">
            {symbol}
          </span>
          <input
            type="text"
            inputMode="decimal"
            value={item.unitPrice}
            onChange={(e) => onUpdate({ unitPrice: e.target.value })}
            placeholder="0.00"
            className="w-full bg-card border border-border rounded-md pl-4 pr-1.5 py-1.5 text-xs focus:outline-none focus:border-accent"
          />
        </div>
        <span className="text-muted">=</span>
        <div className="relative flex-1">
          <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-muted text-xs">
            {symbol}
          </span>
          <input
            type="text"
            inputMode="decimal"
            value={item.totalPrice}
            onChange={(e) => onUpdate({ totalPrice: e.target.value })}
            placeholder="0.00"
            className={`w-full bg-card border ${borderFor("totalPrice")} rounded-md pl-4 pr-1.5 py-1.5 text-xs focus:outline-none focus:border-accent`}
          />
        </div>
      </div>
      {unclear.length > 0 && (
        <p className="text-[11px] text-amber-400">
          Couldn&apos;t read the {unclear.map((f) => UNCLEAR_FIELD_LABELS[f]).join(" or ")}
          {item.unclearNote ? `: ${item.unclearNote}` : ""}
        </p>
      )}

      {/* Row 3: person multi-select */}
      <div ref={dropdownRef} className="relative">
        <button
          onClick={toggleDropdown}
          className={`w-full text-left bg-card border rounded-md px-2 py-1.5 text-xs transition-colors ${
            item.assignedUserIds.length === 0
              ? "border-amber-500/50 text-muted"
              : "border-border text-foreground"
          }`}
        >
          <span className="truncate block">{label}</span>
        </button>
        {dropdownOpen && (
          <div
            className={`absolute z-20 left-0 right-0 bg-card border border-border rounded-lg shadow-lg py-1 max-h-[45vh] overflow-y-auto overscroll-contain ${
              dropUp ? "bottom-full mb-1" : "top-full mt-1"
            }`}
          >
            <div className="flex gap-2 px-2 py-1 border-b border-border">
              <button
                onClick={onSetAll}
                className="text-xs text-accent hover:text-accent/80"
              >
                All
              </button>
              <button
                onClick={onClearAll}
                className="text-xs text-muted hover:text-foreground"
              >
                None
              </button>
            </div>
            {members.map((u) => {
              const checked = item.assignedUserIds.includes(u.id);
              return (
                <button
                  key={u.id}
                  onClick={() => onToggleUser(u.id)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 hover:bg-card-hover text-xs text-left"
                >
                  <div
                    className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${
                      checked
                        ? "border-accent bg-accent"
                        : "border-border bg-background"
                    }`}
                  >
                    {checked && (
                      <svg
                        className="w-2.5 h-2.5 text-white"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={3}
                          d="M5 13l4 4L19 7"
                        />
                      </svg>
                    )}
                  </div>
                  <div
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: u.color }}
                  />
                  <span>{u.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
