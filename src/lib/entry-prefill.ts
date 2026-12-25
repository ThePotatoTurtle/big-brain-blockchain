/**
 * Hand a half-filled entry to the New Entry form from anywhere on the site
 * (the "who's paying" panel, "Add again" on a past entry). It waits in
 * sessionStorage, so it survives the navigation to the home page. Nothing is
 * ever submitted: the person still checks it and presses the button.
 */
export interface EntryPrefill {
  type: "expense" | "settlement";
  item?: string;
  /** Shown above the form, so it's clear where the values came from. */
  hint?: string;
  // expense
  totalCents?: number;
  payers?: { userId: number; amountCents: number }[];
  /** Exact shares. Leave out and give `people` to have the total split evenly. */
  shares?: { userId: number; amountCents: number }[];
  people?: number[];
  // settlement
  fromUserId?: number;
  toUserId?: number;
  amountCents?: number;
}

const KEY = "bbb-entry-prefill";
export const PREFILL_EVENT = "bbb:entry-prefill";
export const ENTRY_FORM_ID = "new-entry";

export function requestPrefill(prefill: EntryPrefill): void {
  sessionStorage.setItem(KEY, JSON.stringify(prefill));
  // Picked up straight away if the form is on this page, on mount otherwise
  window.dispatchEvent(new Event(PREFILL_EVENT));
}

/** Read the waiting prefill, if any, and clear it. */
export function takePrefill(): EntryPrefill | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    return JSON.parse(raw) as EntryPrefill;
  } catch {
    return null;
  }
}
