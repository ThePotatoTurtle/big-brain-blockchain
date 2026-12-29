import { CATEGORIES, NOT_SPENDING } from "@/lib/categories";

interface Props {
  /** "" means none. */
  value: string;
  onChange: (value: string) => void;
}

function Options() {
  return (
    <>
      <option value="">No category</option>
      {CATEGORIES.filter((c) => !NOT_SPENDING.includes(c)).map((c) => (
        <option key={c} value={c}>{c}</option>
      ))}
      <optgroup label="Not counted as spending">
        {NOT_SPENDING.map((c) => (
          <option key={c} value={c}>{c}</option>
        ))}
      </optgroup>
    </>
  );
}

/** The category of a main-ledger expense, as a field in the edit popups. */
export default function CategorySelect({ value, onChange }: Props) {
  return (
    <label className="block">
      <span className="block text-xs text-muted mb-1">Category</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent ${value === "" ? "text-muted" : ""}`}
      >
        <Options />
      </select>
    </label>
  );
}

/** The same choice as a small label on a transaction, changed by tapping it. */
export function CategoryChip({ value, onChange }: Props) {
  return (
    <span
      className={`relative text-[11px] font-medium px-2 py-0.5 rounded-full border text-muted has-[:hover]:text-foreground has-[:focus-visible]:border-accent ${
        value ? "bg-background border-transparent" : "border-dashed border-border"
      }`}
    >
      {value || "+ Category"}
      {/* Invisible and a little larger than the label, so it's easy to hit */}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Category"
        className="absolute -inset-1 w-[calc(100%+0.5rem)] h-[calc(100%+0.5rem)] opacity-0 cursor-pointer"
      >
        <Options />
      </select>
    </span>
  );
}
