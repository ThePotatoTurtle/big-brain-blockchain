import { todayString } from "@/lib/utils";
import { getUserById } from "@/lib/users";
import { isReceiptNotes, parseReceiptNotes, receiptUserNotes } from "@/lib/receipt";
import { generateBalanceGraphPng, LARGE_TX_THRESHOLD_CENTS } from "@/lib/balance-graph";
import type { ReviewStats } from "@/lib/review";
import { renderReviewPngs, type ReviewImageOptions } from "@/lib/review-image";
import { deliverReviewPages } from "@/lib/review-delivery";

const GRAPH_FILENAME = "balance.png";
/** Delay before the graph message so it reliably lands after the main one. */
const GRAPH_FOLLOWUP_DELAY_MS = 3_000;

/** Optional trip context shared by all notification types. */
interface TripContext {
  tripName?: string; // shown as a [Trip Name] title prefix
  currency?: string; // "JPY" formats as ¥ whole yen; default CAD dollars
}

interface ExpenseNotification extends TripContext {
  type: "expense";
  date: string;
  item: string;
  notes: string | null;
  totalAmountCents: number;
  payers: { userId: number; amountCents: number }[];
  shares: { userId: number; amountCents: number }[];
  createdById: number;
  imageUrls?: string[];
}

interface SettlementNotification extends TripContext {
  type: "settlement";
  date: string;
  item: string;
  notes: string | null;
  fromUserId: number;
  toUserId: number;
  amountCents: number;
  createdById: number;
  imageUrls?: string[];
}

/** An entry deleted, or put back by the Undo that follows a delete. */
interface DeletionNotification extends TripContext {
  type: "deletion" | "restored";
  item: string;
  transactionType: "expense" | "settlement";
  totalAmountCents: number | null;
  date: string;
}

interface TransferNotification extends TripContext {
  type: "transfer";
  tripName: string;
  /** Net main-ledger adjustment per user, in CAD cents. */
  lines: { userId: number; amountCents: number }[];
  dateRange: string;
  /** Total gross spend per currency (minor units). */
  currencyTotals: Record<string, number>;
  /** currency -> category -> minor units. */
  categoryTotals: Record<string, Record<string, number>>;
  /** currency -> userId -> minor units. */
  perPerson: Record<string, Record<number, number>>;
}

interface ConversionNotification extends TripContext {
  type: "conversion";
  tripName: string;
  /** Foreign currency codes that were zeroed out (e.g. ["JPY"]). */
  foreignCodes: string[];
  /** Resulting CAD balance change per user, in CAD cents. */
  cadLines: { userId: number; amountCents: number }[];
  /** Rate(s) used, e.g. "1 CAD = 113.55 JPY". */
  rateNote: string;
}

/** How an expense looked before an edit, for the "Changed" lines. */
export interface PreviousExpense {
  currency?: string;
  item: string;
  date: string;
  totalAmountCents: number | null;
  notes: string | null;
  payers?: { userId: number; amountCents: number }[] | null;
  shares?: { userId: number; amountCents: number }[] | null;
}

/** How a settlement looked before an edit. */
export interface PreviousSettlement {
  currency?: string;
  date: string;
  amountCents: number;
  fromUserId: number;
  toUserId: number;
  notes: string | null;
}

interface EditedExpenseNotification extends TripContext {
  type: "edited_expense";
  previous?: PreviousExpense;
  date: string;
  item: string;
  notes: string | null;
  totalAmountCents: number;
  payers: { userId: number; amountCents: number }[];
  shares: { userId: number; amountCents: number }[];
  createdById: number;
  imageUrls?: string[];
}

interface EditedSettlementNotification extends TripContext {
  type: "edited_settlement";
  previous?: PreviousSettlement;
  date: string;
  item: string;
  notes: string | null;
  fromUserId: number;
  toUserId: number;
  amountCents: number;
  createdById: number;
  imageUrls?: string[];
}

export type TransactionNotification =
  | ExpenseNotification
  | SettlementNotification
  | DeletionNotification
  | EditedExpenseNotification
  | EditedSettlementNotification
  | TransferNotification
  | ConversionNotification;

interface EmbedField {
  name: string;
  value: string;
  inline: boolean;
}

export interface DiscordEmbed {
  /** Small line above the title. */
  author?: { name: string };
  title: string;
  description?: string;
  color: number;
  fields: EmbedField[];
  timestamp?: string;
  url?: string;
  image?: { url: string };
  footer?: { text: string };
}

/**
 * A self-expense charges the payer(s) exactly what they paid — the net balance
 * change for everyone is zero (recorded for stats, no one owes anyone).
 */
function isSelfExpense(
  payers: { userId: number; amountCents: number }[],
  shares: { userId: number; amountCents: number }[]
): boolean {
  const net = new Map<number, number>();
  for (const p of payers) net.set(p.userId, (net.get(p.userId) ?? 0) + p.amountCents);
  for (const s of shares) net.set(s.userId, (net.get(s.userId) ?? 0) - s.amountCents);
  return shares.length > 0 && Array.from(net.values()).every((v) => v === 0);
}

/** Format minor units for the given currency (JPY = whole yen, default = dollars). */
function money(n: number, currency?: string): string {
  const abs = Math.abs(n);
  if (currency === "JPY") return `¥${abs.toLocaleString("en-US")}`;
  const dollars = (abs / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return currency && currency !== "CAD" ? `${dollars} ${currency}` : `$${dollars}`;
}

/** Like money(), but keeps a leading "-" for negative values (rebate/refund entries). */
function moneySigned(n: number, currency?: string): string {
  return `${n < 0 ? "-" : ""}${money(n, currency)}`;
}

/* ------------------------- shared embed pieces -------------------------- */

const COLOR = {
  expense: 0x3b82f6, // blue
  rebate: 0x06b6d4, // cyan
  settlement: 0x10b981, // green
  edited: 0xf59e0b, // amber
  deleted: 0xef4444, // red
};

/** Receipts list this many lines; longer ones show one fewer plus "+N more". */
const MAX_ITEM_LINES = 10;

const nameOf = (id: number) => getUserById(id)?.name ?? "?";

/** Escape Discord markdown in text people typed, so "5*5" or "a_b" shows as written. */
function esc(s: string): string {
  return s.replace(/([\\*_~`|>])/g, "\\$1");
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}

/**
 * Typed text cut to `max` characters and then escaped. Cutting first means the
 * cut can never land between a backslash and the character it escapes.
 */
function escFit(s: string, max: number): string {
  let keep = max;
  let out = esc(truncate(s, keep));
  while (out.length > max && keep > 10) {
    keep -= 10;
    out = esc(truncate(s, keep));
  }
  return out;
}

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "Sun, Oct 18", with the year added when it isn't the current one. */
function prettyDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const thisYear = iso.slice(0, 4) === todayString().slice(0, 4);
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(thisYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
}

/** The small line above the title: what happened, and on which trip. */
function label(text: string, tripName?: string): { name: string } {
  return { name: truncate(tripName ? `${text} · ${tripName}` : text, 256) };
}

/** One cell per person; Discord lays inline fields out three to a row. */
function splitFields(
  shares: { userId: number; amountCents: number }[],
  currency?: string
): EmbedField[] {
  // Discord allows 25 fields; leave room for the others.
  return shares.slice(0, 18).map((s) => ({
    name: nameOf(s.userId),
    value: moneySigned(s.amountCents, currency),
    inline: true,
  }));
}

function noteField(text: string | null | undefined): EmbedField[] {
  const note = text?.trim();
  return note ? [{ name: "Note", value: escFit(note, 500), inline: false }] : [];
}

/**
 * Split scanner-written notes into an item list, a footer line and whatever
 * the person typed themselves. Notes that didn't come from the scanner are
 * returned whole as the note.
 */
function receiptParts(
  notes: string | null,
  currency: string | undefined,
  shareIds: number[]
): { items: EmbedField[]; footer: string[]; note: string | null } {
  const decimals = currency === "JPY" ? 0 : 2;
  const parsed = notes && isReceiptNotes(notes) ? parseReceiptNotes(notes, decimals) : null;
  if (!notes || !parsed) return { items: [], footer: [], note: notes };

  const minor = (price: string) => Math.round(Number(price) * Math.pow(10, decimals));
  const line = (it: (typeof parsed)[number]) => {
    const qty = it.quantity !== 1 ? ` ×${it.quantity}` : "";
    // Only name people when the item wasn't shared by everyone in the split
    const everyone = shareIds.every((id) => it.assignedUserIds.includes(id));
    const who = !it.assignedUserIds.length ? " · Unassigned" : everyone ? "" : ` · ${it.assignedUserIds.map(nameOf).join(", ")}`;
    const price = it.totalPrice ? moneySigned(minor(it.totalPrice), currency) : "—";
    return `${escFit(it.description || "Item", 60)}${qty} · ${price}${who}`;
  };

  const shown = parsed.length > MAX_ITEM_LINES ? parsed.slice(0, MAX_ITEM_LINES - 1) : parsed;
  const hidden = parsed.slice(shown.length);
  const lines = shown.map(line);
  if (hidden.length > 0) {
    const rest = hidden.reduce((sum, it) => sum + minor(it.totalPrice), 0);
    lines.push(`+${hidden.length} more · ${moneySigned(rest, currency)}`);
  }

  const footer: string[] = [];
  const subtotal = /^Items subtotal: (.+)$/m.exec(notes)?.[1];
  const markup = /^Tax\/tip markup: (.+)$/m.exec(notes)?.[1];
  if (subtotal) footer.push(`Subtotal ${subtotal}`);
  if (markup) footer.push(`tax and tip ${markup.startsWith("-") ? "" : "+"}${markup}`);

  return {
    items: [
      {
        name: `${parsed.length} item${parsed.length === 1 ? "" : "s"}`,
        value: truncate(lines.join("\n"), 1024),
        inline: false,
      },
    ],
    footer,
    note: receiptUserNotes(notes) || null,
  };
}

function footerOf(parts: string[]): { text: string } | undefined {
  return parts.length > 0 ? { text: truncate(parts.join(" · "), 2048) } : undefined;
}

/* ------------------------------- expenses ------------------------------- */

function buildExpenseEmbed(
  data: ExpenseNotification | EditedExpenseNotification
): DiscordEmbed {
  const edited = data.type === "edited_expense";
  // Negative total = a rebate/refund entry (money going back to people)
  const isRebate = data.totalAmountCents < 0;
  const receipt = receiptParts(
    data.notes,
    data.currency,
    data.shares.map((s) => s.userId)
  );

  const payers =
    data.payers.length === 1
      ? `**${nameOf(data.payers[0].userId)}**`
      : joinAnd(
          data.payers.map(
            (p) => `**${nameOf(p.userId)}** (${moneySigned(p.amountCents, data.currency)})`
          )
        );

  const footer = [...receipt.footer];
  if (data.tripName) footer.push(data.currency ?? "CAD");
  if (isSelfExpense(data.payers, data.shares)) footer.push("Self expense");

  const what = isRebate ? "rebate" : "expense";
  const changes = edited && data.previous ? expenseChanges(data.previous, data) : [];

  return {
    author: label(
      `${edited ? `Edited ${what}` : `New ${what}`}${receipt.items.length ? " · receipt" : ""}`,
      data.tripName
    ),
    title: escFit(data.item, 256),
    description: `**${moneySigned(data.totalAmountCents, data.currency)}** ${
      isRebate ? "rebated by" : "paid by"
    } ${payers} · ${prettyDate(data.date)}`,
    color: edited ? COLOR.edited : isRebate ? COLOR.rebate : COLOR.expense,
    fields: [
      ...changedField(changes),
      ...splitFields(data.shares, data.currency),
      ...receipt.items,
      ...noteField(receipt.note),
    ],
    footer: footerOf(footer),
  };
}

/* ------------------------------ settlements ----------------------------- */

function buildSettlementEmbed(
  data: SettlementNotification | EditedSettlementNotification
): DiscordEmbed {
  const edited = data.type === "edited_settlement";
  const from = nameOf(data.fromUserId);
  const to = nameOf(data.toUserId);
  // The item is auto-named "X paid Y" unless someone typed their own
  const custom = data.item && data.item !== `${from} paid ${to}` ? data.item : null;
  const changes = edited && data.previous ? settlementChanges(data.previous, data) : [];

  return {
    author: label(edited ? "Edited settlement" : "Settlement", data.tripName),
    title: `${from} → ${to}`,
    description:
      `**${money(data.amountCents, data.currency)}** · ${prettyDate(data.date)}` +
      (custom ? `\n${escFit(custom, 300)}` : ""),
    color: edited ? COLOR.edited : COLOR.settlement,
    fields: [...changedField(changes), ...noteField(data.notes)],
    footer: footerOf(data.tripName ? [data.currency ?? "CAD"] : []),
  };
}

/* ------------------------------- deletions ------------------------------ */

function buildDeletionEmbed(data: DeletionNotification): DiscordEmbed {
  const restored = data.type === "restored";
  const what =
    data.transactionType === "settlement"
      ? "settlement"
      : (data.totalAmountCents ?? 0) < 0
        ? "rebate"
        : "expense";
  const amount =
    data.totalAmountCents != null
      ? `**${moneySigned(data.totalAmountCents, data.currency)}** · `
      : "";

  return {
    author: label(`${restored ? "Restored" : "Deleted"} ${what}`, data.tripName),
    title: restored ? escFit(data.item, 250) : `~~${escFit(data.item, 250)}~~`,
    description: `${amount}${prettyDate(data.date)}`,
    color: restored ? COLOR.edited : COLOR.deleted,
    fields: [],
    footer: footerOf(data.tripName ? [data.currency ?? "CAD"] : []),
  };
}

/* ---------------------------- what an edit changed ---------------------- */

function changedField(lines: string[]): EmbedField[] {
  return lines.length > 0
    ? [{ name: "Changed", value: truncate(lines.join("\n"), 1024), inline: false }]
    : [];
}

const sameIds = (a: number[], b: number[]) =>
  a.length === b.length && a.every((id) => b.includes(id));
const amountKey = (list: { userId: number; amountCents: number }[]) =>
  list
    .map((x) => `${x.userId}:${x.amountCents}`)
    .sort()
    .join(",");

function expenseChanges(
  prev: PreviousExpense,
  data: EditedExpenseNotification
): string[] {
  const out: string[] = [];
  const cur = data.currency;
  const oldCurrency = prev.currency ?? cur;
  if (prev.item !== data.item) {
    out.push(`Name: ${escFit(prev.item, 80)} → ${escFit(data.item, 80)}`);
  }
  const totalChanged =
    prev.totalAmountCents != null && (prev.totalAmountCents !== data.totalAmountCents || oldCurrency !== cur);
  if (totalChanged) {
    out.push(
      `Total: ${moneySigned(prev.totalAmountCents!, oldCurrency)} → ${moneySigned(data.totalAmountCents, cur)}`
    );
  }
  if (prev.date !== data.date) {
    out.push(`Date: ${prettyDate(prev.date)} → ${prettyDate(data.date)}`);
  }

  // Entries from before payers and shares were stored can't be compared
  if (prev.payers?.length) {
    const before = prev.payers.map((p) => p.userId);
    const after = data.payers.map((p) => p.userId);
    if (!sameIds(before, after)) {
      out.push(
        `Paid by: ${joinAnd(before.map(nameOf))} → ${joinAnd(after.map(nameOf))}`
      );
    } else if (!totalChanged && amountKey(prev.payers) !== amountKey(data.payers)) {
      out.push("Paid by: amounts changed");
    }
  }
  if (prev.shares?.length) {
    const before = prev.shares.map((s) => s.userId);
    const after = data.shares.map((s) => s.userId);
    const added = after.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !after.includes(id));
    if (added.length || removed.length) {
      const bits = [
        added.length ? `added ${joinAnd(added.map(nameOf))}` : "",
        removed.length ? `removed ${joinAnd(removed.map(nameOf))}` : "",
      ].filter(Boolean);
      out.push(`Split: ${bits.join(", ")}`);
    } else if (!totalChanged && amountKey(prev.shares) !== amountKey(data.shares)) {
      out.push("Split: amounts changed");
    }
  }

  if ((prev.notes ?? "") !== (data.notes ?? "")) {
    out.push(
      isReceiptNotes(prev.notes) || isReceiptNotes(data.notes)
        ? "Receipt items or note updated"
        : "Note updated"
    );
  }
  return out;
}

function settlementChanges(
  prev: PreviousSettlement,
  data: EditedSettlementNotification
): string[] {
  const out: string[] = [];
  if (prev.fromUserId !== data.fromUserId || prev.toUserId !== data.toUserId) {
    out.push(
      `Who: ${nameOf(prev.fromUserId)} → ${nameOf(prev.toUserId)} became ${nameOf(data.fromUserId)} → ${nameOf(data.toUserId)}`
    );
  }
  const oldCurrency = prev.currency ?? data.currency;
  if (prev.amountCents !== data.amountCents || oldCurrency !== data.currency) {
    out.push(
      `Amount: ${money(prev.amountCents, oldCurrency)} → ${money(data.amountCents, data.currency)}`
    );
  }
  if (prev.date !== data.date) {
    out.push(`Date: ${prettyDate(prev.date)} → ${prettyDate(data.date)}`);
  }
  if ((prev.notes ?? "") !== (data.notes ?? "")) out.push("Note updated");
  return out;
}

function buildTransferEmbed(data: TransferNotification): DiscordEmbed {
  // Who ends up owing / being owed on the main ledger
  const owed = data.lines.filter((l) => l.amountCents > 0);
  const owes = data.lines.filter((l) => l.amountCents < 0);
  const balanceStr =
    data.lines.length > 0
      ? [
          owed.length
            ? "Owed:\n" + owed.map((l) => `• ${nameOf(l.userId)}: +${money(l.amountCents)}`).join("\n")
            : "",
          owes.length
            ? "Owes:\n" + owes.map((l) => `• ${nameOf(l.userId)}: -${money(l.amountCents)}`).join("\n")
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : "All settled within the trip — nothing moved.";

  const fields: { name: string; value: string; inline: boolean }[] = [
    { name: "Trip window", value: data.dateRange, inline: false },
    { name: "Balances moved to main ledger", value: truncate(balanceStr, 1024), inline: false },
  ];

  // Per-currency spending breakdown
  for (const cur of Object.keys(data.currencyTotals)) {
    fields.push({
      name: `Total spend — ${cur}`,
      value: moneySigned(data.currencyTotals[cur], cur),
      inline: false,
    });
    const cats = data.categoryTotals[cur] ?? {};
    const catStr = Object.entries(cats)
      .sort((a, b) => b[1] - a[1])
      .map(([cat, v]) => `• ${cat}: ${moneySigned(v, cur)}`)
      .join("\n");
    if (catStr) fields.push({ name: `By category — ${cur}`, value: truncate(catStr, 1024), inline: true });

    const people = data.perPerson[cur] ?? {};
    const personStr = Object.entries(people)
      .sort((a, b) => b[1] - a[1])
      .map(([uid, v]) => `• ${nameOf(Number(uid))}: ${moneySigned(v, cur)}`)
      .join("\n");
    if (personStr) fields.push({ name: `By person — ${cur}`, value: truncate(personStr, 1024), inline: true });
  }

  return {
    title: `🔒 Trip closed: ${data.tripName}`,
    color: 0x8b5cf6, // violet
    fields,
    timestamp: new Date().toISOString(),
  };
}

function buildConversionEmbed(data: ConversionNotification): DiscordEmbed {
  const lineStr =
    data.cadLines.length > 0
      ? data.cadLines
          .map((l) => {
            const name = getUserById(l.userId)?.name ?? "?";
            const sign = l.amountCents > 0 ? "+" : l.amountCents < 0 ? "-" : "";
            return `${name}: ${sign}${money(l.amountCents)}`;
          })
          .join("\n")
      : "No CAD balance change.";

  return {
    title: `[${data.tripName}] ${data.foreignCodes.join("/")} balances converted to CAD`,
    color: 0x14b8a6, // teal
    fields: [
      { name: "Rate", value: data.rateNote, inline: false },
      { name: "CAD balance change", value: lineStr, inline: false },
    ],
    timestamp: new Date().toISOString(),
  };
}

/**
 * Balance graph for large transactions. Main-ledger new expenses/settlements
 * only \u2014 trip balances are isolated and may be non-CAD, so a CAD balance chart
 * wouldn't be meaningful there. Uses the absolute amount so a large negative
 * (rebate/refund) qualifies too.
 */
async function maybeBalanceGraph(
  data: TransactionNotification
): Promise<Buffer | null> {
  if (data.type !== "expense" && data.type !== "settlement") return null;
  if (data.tripName) return null;

  const amount =
    data.type === "expense" ? data.totalAmountCents : data.amountCents;
  if (Math.abs(amount) < LARGE_TX_THRESHOLD_CENTS) return null;

  const userIds =
    data.type === "expense"
      ? [...data.payers.map((p) => p.userId), ...data.shares.map((s) => s.userId)]
      : [data.fromUserId, data.toUserId];

  // Pass the entry's own date so a heavily backdated one re-anchors the window
  // instead of falling off the left edge.
  return generateBalanceGraphPng(userIds, data.date);
}

/** The embed for a notification, before any photos or chart are attached. */
export function buildNotificationEmbed(data: TransactionNotification): DiscordEmbed {
  switch (data.type) {
    case "deletion":
    case "restored":
      return buildDeletionEmbed(data);
    case "conversion":
      return buildConversionEmbed(data);
    case "transfer":
      return buildTransferEmbed(data);
    case "expense":
    case "edited_expense":
      return buildExpenseEmbed(data);
    case "settlement":
    case "edited_settlement":
      return buildSettlementEmbed(data);
  }
}

export async function sendDiscordNotification(
  data: TransactionNotification
): Promise<void> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) {
    console.warn("DISCORD_WEBHOOK_URL not set, skipping notification");
    return;
  }

  const embed = buildNotificationEmbed(data);
  const embeds: DiscordEmbed[] = [embed];

  // Attach photos. One image goes straight on the main embed. For several,
  // Discord merges multiple embeds that share one `url` into a single gallery.
  const imageUrls = ("imageUrls" in data ? data.imageUrls : undefined) ?? [];
  if (imageUrls.length === 1) {
    embed.image = { url: imageUrls[0] };
  } else if (imageUrls.length > 1) {
    const galleryUrl = imageUrls[0];
    embed.url = galleryUrl;
    embed.image = { url: imageUrls[0] };
    for (let i = 1; i < imageUrls.length && embeds.length < 4; i++) {
      embeds.push({
        title: "",
        color: embed.color,
        fields: [],
        url: galleryUrl,
        image: { url: imageUrls[i] },
      });
    }
  }

  // An embed has one image slot. With no photo in it, the balance chart goes
  // there and the whole notification is a single message.
  if (imageUrls.length === 0) {
    let graphPng: Buffer | null = null;
    try {
      graphPng = await maybeBalanceGraph(data);
    } catch (err) {
      console.error("Balance graph failed:", err);
    }
    if (graphPng) {
      const png = graphPng;
      embed.image = { url: `attachment://${GRAPH_FILENAME}` };
      const withChart = JSON.stringify({ username: "Big Brain Blockchain", embeds });
      await postWebhook(url, () => {
        // Fresh body per attempt so retries can't reuse a consumed stream
        const form = new FormData();
        form.append("payload_json", withChart);
        form.append(
          "files[0]",
          new Blob([new Uint8Array(png)], { type: "image/png" }),
          GRAPH_FILENAME
        );
        return { method: "POST", body: form };
      });
      return;
    }
  }

  await postWebhook(url, () => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "Big Brain Blockchain", embeds }),
  }));
  if (imageUrls.length === 0) return;

  // With photos, the chart follows as its own message so it never competes
  // with them for the image slot. A failure here never affects the message above.
  try {
    const graphPng = await maybeBalanceGraph(data);
    if (!graphPng) return;

    await postGraphMessage(
      url,
      `Balance history: ${"item" in data ? data.item : ""}`,
      embed.color,
      graphPng
    );
  } catch (err) {
    console.error("Balance graph message failed:", err);
  }
}

/** Post a balance chart as its own follow-up message, after a short gap. */
async function postGraphMessage(
  url: string,
  title: string,
  color: number,
  graphPng: Buffer
): Promise<void> {
  // Discord orders by receipt time; a brief gap guarantees the chart lands
  // after the message it follows rather than racing ahead of it.
  await new Promise((r) => setTimeout(r, GRAPH_FOLLOWUP_DELAY_MS));

  const graphPayload = JSON.stringify({
    username: "Big Brain Blockchain",
    embeds: [
      {
        title: escFit(title, 256),
        color,
        fields: [],
        timestamp: new Date().toISOString(),
        image: { url: `attachment://${GRAPH_FILENAME}` },
      },
    ],
  });

  await postWebhook(url, () => {
    // Fresh body per attempt so retries can't reuse a consumed stream
    const form = new FormData();
    form.append("payload_json", graphPayload);
    form.append(
      "files[0]",
      new Blob([new Uint8Array(graphPng)], { type: "image/png" }),
      GRAPH_FILENAME
    );
    // No explicit Content-Type — fetch adds the multipart boundary itself
    return { method: "POST", body: form };
  });
}

/**
 * Which look the review cards are posted with. `npm run review-preview` renders
 * the alternatives (see REVIEW_THEMES in review-image.ts). The yearly card is
 * long, so it goes out as several same-size images, one per message: Discord
 * shrinks a tall image, but shows equal landscape ones at one width.
 */
export const REVIEW_CARD_STYLE: Record<ReviewStats["period"]["kind"], ReviewImageOptions> = {
  month: { theme: "blue", layout: "dashboard", chart: false },
  year: { theme: "blue", layout: "pages", chart: true },
};

/** Post a month-in-review or year-in-review card as one or more images. */
export async function sendReviewCard(stats: ReviewStats, startPage = 1) {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) {
    return { posted: false, error: "Review webhook is not configured", pages: [] };
  }

  const webhook = new URL(url);
  webhook.searchParams.set("wait", "true");
  const pngs = renderReviewPngs(stats, REVIEW_CARD_STYLE[stats.period.kind]);
  return deliverReviewPages(pngs.length, startPage, async (page) => {
    const payloadJson = JSON.stringify({
      username: "Big Brain Blockchain",
      ...(page === 1 ? { content: `**${stats.period.label} in review**` } : {}),
    });
    const form = new FormData();
    form.append("payload_json", payloadJson);
    form.append("files[0]", new Blob([new Uint8Array(pngs[page - 1])], { type: "image/png" }), `review-${page}.png`);
    return fetch(webhook, { method: "POST", body: form, signal: AbortSignal.timeout(6000) });
  });
}

/** POST to the webhook, retrying up to 3 times (transient TLS errors are common). */
async function postWebhook(
  url: string,
  buildRequest: () => RequestInit
): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { ...buildRequest(), signal: AbortSignal.timeout(6000) });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        console.error(`Discord webhook failed (${res.status}):`, text);
      }
      return; // success or non-retryable error
    } catch (err) {
      if (attempt < 3 && !(err instanceof Error && err.name === "TimeoutError")) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw err; // give up after 3 attempts
    }
  }
}
