"use client";

import { useEffect, useRef, useState } from "react";
import type { ItemSuggestion } from "@/lib/item-suggestions";
import { getUserById } from "@/lib/users";

const MAX_SHOWN = 4;

/**
 * The Item field, with places you've been before offered underneath while
 * typing. Picking one also hands back who was there last time.
 */
export default function ItemInput({
  value,
  onChange,
  onPick,
  placeholder,
  suggest,
}: {
  value: string;
  onChange: (value: string) => void;
  onPick: (suggestion: ItemSuggestion) => void;
  placeholder: string;
  suggest: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [items, setItems] = useState<ItemSuggestion[]>([]);
  const requested = useRef(false);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stayOpen = () => {
    if (closing.current) clearTimeout(closing.current);
  };
  useEffect(() => stayOpen, []);

  // Loaded the first time the field is used. If it fails, it's a plain field.
  const load = () => {
    if (requested.current) return;
    requested.current = true;
    fetch("/api/items")
      .then((res) => (res.ok ? res.json() : []))
      .then(setItems)
      .catch(() => {});
  };

  const query = value.trim().toLowerCase();
  const matches = items
    .filter((s) => {
      const name = s.name.toLowerCase();
      return query ? name.includes(query) && name !== query : s.count > 1;
    })
    // Names starting with what was typed come before names merely containing it
    .sort(
      (a, b) =>
        Number(b.name.toLowerCase().startsWith(query)) -
        Number(a.name.toLowerCase().startsWith(query))
    )
    .slice(0, MAX_SHOWN);

  return (
    <div
      onFocus={() => {
        stayOpen();
        setFocused(true);
        if (suggest) load();
      }}
      // Closing moves the form up, so wait until a tap further down has landed
      onBlur={() => {
        stayOpen();
        closing.current = setTimeout(() => setFocused(false), 250);
      }}
    >
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent"
      />
      {suggest && focused && matches.length > 0 && (
        <>
          <p className="mt-1.5 text-[11px] text-muted">Been before? Dots are who was in.</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {matches.map((s) => (
              <button
                key={s.name}
                type="button"
                // Keeps the keyboard up
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPick(s)}
                className="max-w-full flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-full bg-accent/10 text-accent hover:bg-accent/20 transition-colors"
              >
                <span className="truncate">{s.name}</span>
                <span className="flex gap-1 shrink-0" title={s.people.map((id) => getUserById(id)?.name).join(", ")}>
                  {s.people.map((id) => (
                    <span
                      key={id}
                      className="w-2 h-2 rounded-full ring-1 ring-foreground/30"
                      style={{ backgroundColor: getUserById(id)?.color }}
                    />
                  ))}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
