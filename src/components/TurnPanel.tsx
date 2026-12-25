"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Balance } from "@/lib/types";
import { centsToDisplay, dollarsToCents } from "@/lib/utils";
import { requestPrefill } from "@/lib/entry-prefill";
import { balancesAfter, payingOrder, settleUpPlan, wheelOdds, wholePercents } from "@/lib/settle-up";

const SPIN_MS = 4200;

function signed(cents: number): string {
  return `${cents > 0 ? "+" : ""}${centsToDisplay(cents)}`;
}

function amountClass(cents: number): string {
  return cents < 0 ? "text-negative" : cents > 0 ? "text-positive" : "text-muted";
}

function Dot({ color }: { color: string }) {
  return (
    <span
      className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-foreground/20"
      style={{ backgroundColor: color }}
    />
  );
}

/** One wheel slice as an SVG path; angles in turns, clockwise from the top. */
function slicePath(from: number, to: number): string {
  // A lone person gets the whole wheel, which a single arc can't draw
  if (to - from > 0.9999) return "M50 2 A48 48 0 1 1 49.99 2 Z";
  const point = (turn: number) => {
    const a = turn * 2 * Math.PI;
    return `${(50 + 48 * Math.sin(a)).toFixed(3)} ${(50 - 48 * Math.cos(a)).toFixed(3)}`;
  };
  return `M50 50 L${point(from)} A48 48 0 ${to - from > 0.5 ? 1 : 0} 1 ${point(to)} Z`;
}

export type TurnTabId = "turn" | "settle";

export default function TurnPanel({
  balances,
  initialTab,
  onClose,
}: {
  balances: Balance[];
  initialTab: TurnTabId;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<TurnTabId>(initialTab);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Who's paying"
        className="bg-card rounded-t-xl sm:rounded-xl w-full sm:max-w-md sm:mx-4 max-h-[88vh] flex flex-col shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-3 border-b border-border flex items-center gap-2">
          <div className="flex flex-1 bg-background rounded-lg p-1">
            {(
              [
                ["turn", "Who's paying?"],
                ["settle", "Settle up"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`flex-1 py-1.5 text-sm font-medium rounded-md transition-colors ${
                  tab === id ? "bg-accent text-white" : "text-muted hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-full text-muted hover:text-foreground hover:bg-muted/20 transition-colors"
            aria-label="Close"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="overflow-y-auto p-4">
          {tab === "turn" ? (
            <TurnTab balances={balances} onClose={onClose} />
          ) : (
            <SettleTab balances={balances} onClose={onClose} />
          )}
        </div>
      </div>
    </div>
  );
}

function TurnTab({ balances, onClose }: { balances: Balance[]; onClose: () => void }) {
  const [here, setHere] = useState<Set<number>>(() => new Set());
  const [bill, setBill] = useState("");
  // Null until the wheel is spun for the people ticked right now
  const [rotation, setRotation] = useState<number | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [spunId, setSpunId] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const order = useMemo(
    () => payingOrder(balances.filter((b) => here.has(b.userId))),
    [balances, here]
  );
  const slices = useMemo(() => {
    const odds = wheelOdds(order);
    const percents = wholePercents(odds.map((s) => s.chance));
    return odds.map((s, i) => ({ ...s, percent: percents[i], person: order[i] }));
  }, [order]);

  const ready = order.length >= 2;
  const payer = order.find((b) => b.userId === spunId) ?? order[0];
  // Before a spin the pointer rests on whoever is up
  const turned = rotation ?? (slices.length > 0 ? 1 - (slices[0].from + slices[0].to) / 2 : 0);
  // Level balances: nobody is "furthest behind"
  const tied = order.filter((b) => b.balanceCents === order[0].balanceCents);
  const isTie = tied.length > 1;
  const billCents = dollarsToCents(bill);
  const after = ready && billCents > 0 ? balancesAfter(order, payer.userId, billCents) : null;

  const toggle = (id: number) => {
    if (spinning) return;
    setSpunId(null);
    setRotation(null);
    setHere((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const spin = () => {
    if (spinning || !ready) return;
    const roll = crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
    const hit = slices.find((s) => roll < s.to) ?? slices[slices.length - 1];
    // Stop where the roll landed within the winner's slice, but clear of its
    // edges, so nobody can argue about the line
    const within = Math.min((roll - hit.from) / (hit.to - hit.from), 1);
    const target = 1 - (hit.from + (hit.to - hit.from) * (0.15 + 0.7 * within));
    setSpunId(null);
    setSpinning(true);
    setRotation(Math.ceil(turned) + 5 + target);
    timer.current = setTimeout(() => {
      setSpinning(false);
      setSpunId(hit.person.userId);
    }, SPIN_MS);
  };

  const use = () => {
    requestPrefill({
      type: "expense",
      hint: spunId
        ? `The wheel picked ${payer.name}.`
        : isTie
          ? `${payer.name} is paying this one.`
          : `${payer.name} is up: furthest behind of everyone there.`,
      totalCents: billCents > 0 ? billCents : undefined,
      payers: [{ userId: payer.userId, amountCents: billCents }],
      people: order.map((b) => b.userId),
    });
    onClose();
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs text-muted">Who&apos;s here?</p>
          <button
            onClick={() => {
              if (spinning) return;
              setSpunId(null);
              setRotation(null);
              setHere(here.size === balances.length ? new Set() : new Set(balances.map((b) => b.userId)));
            }}
            className="text-xs text-accent hover:underline"
          >
            {here.size === balances.length ? "Clear" : "Select all"}
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {balances.map((b) => {
            const on = here.has(b.userId);
            return (
              <button
                key={b.userId}
                onClick={() => toggle(b.userId)}
                aria-pressed={on}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm border transition-colors ${
                  on ? "border-accent bg-accent/15 text-foreground" : "border-border text-muted hover:border-muted"
                }`}
              >
                <Dot color={b.color} />
                {b.name}
              </button>
            );
          })}
        </div>
      </div>

      {!ready && (
        <p className="text-sm text-muted text-center py-6">
          Pick at least two people to see whose turn it is.
        </p>
      )}

      {ready && (
        <>
          <div className="bg-background rounded-xl p-4 text-center" aria-live="polite">
            <p className="text-lg font-semibold">
              {spinning
                ? "Spinning..."
                : spunId
                  ? `The wheel says ${payer.name}`
                  : !isTie
                    ? `${payer.name}'s turn`
                    : tied.length === order.length
                      ? "It's a tie"
                      : `${tied.slice(0, -1).map((b) => b.name).join(", ")} and ${tied[tied.length - 1].name} are tied`}
            </p>
            <p className="text-xs text-muted mt-0.5">
              {spinning ? (
                "Round and round it goes"
              ) : (
                <>
                  {spunId
                    ? "No take-backs. They're at "
                    : isTie
                      ? "Spin for it, or argue about it. Level at "
                      : "Furthest behind of everyone here, at "}
                  <span className={`font-mono ${amountClass(payer.balanceCents)}`}>{signed(payer.balanceCents)}</span>
                </>
              )}
            </p>
          </div>

          <div>
            <label htmlFor="turn-bill" className="block text-xs text-muted mb-1">
              Bill (optional, split evenly)
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted text-sm">$</span>
              <input
                id="turn-bill"
                type="text"
                inputMode="decimal"
                value={bill}
                onChange={(e) => setBill(e.target.value)}
                placeholder="0.00"
                className="w-full bg-background border border-border rounded-lg pl-7 pr-3 py-2 text-sm focus:outline-none focus:border-accent"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            {order.map((b) => (
              <div key={b.userId} className="flex items-center gap-2 text-sm">
                <Dot color={b.color} />
                <span className={b.userId === payer.userId && !spinning && (spunId || !isTie) ? "font-semibold" : ""}>{b.name}</span>
                <span className={`ml-auto font-mono text-xs ${after ? "text-muted" : amountClass(b.balanceCents)}`}>
                  {signed(b.balanceCents)}
                </span>
                {after && (
                  // Kept in place while spinning, so the columns don't jump about
                  <span className={`flex items-center gap-2 ${spinning ? "invisible" : ""}`}>
                    <span className="text-muted text-xs" aria-label="becomes">→</span>
                    <span className={`font-mono text-xs font-semibold min-w-20 text-right ${amountClass(after.get(b.userId)!)}`}>
                      {signed(after.get(b.userId)!)}
                    </span>
                  </span>
                )}
              </div>
            ))}
          </div>

          <div className="border-t border-border pt-3">
            <p className="text-xs text-muted mb-3">Or leave it to chance. The further behind, the bigger the slice.</p>
            <div className="flex items-center gap-4">
              <div className="relative w-32 h-32 shrink-0">
                {/* Pointer */}
                <div className="absolute -top-1 left-1/2 -translate-x-1/2 z-10 w-0 h-0 border-x-[7px] border-x-transparent border-t-[12px] border-t-foreground" />
                <svg
                  viewBox="0 0 100 100"
                  className="w-full h-full"
                  style={{
                    transform: `rotate(${turned}turn)`,
                    transition: spinning ? `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.7, 0.1, 1)` : "none",
                  }}
                  aria-hidden="true"
                >
                  {slices.map((s) => (
                    <path
                      key={s.person.userId}
                      d={slicePath(s.from, s.to)}
                      fill={s.person.color}
                      stroke="var(--card)"
                      strokeWidth={1.5}
                    />
                  ))}
                  {/* A rim, so a dark slice doesn't melt into a dark theme */}
                  <circle cx="50" cy="50" r="48.5" fill="none" stroke="var(--foreground)" strokeOpacity="0.3" />
                  <circle cx="50" cy="50" r="9" fill="var(--card)" />
                </svg>
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <ul className="text-xs text-muted space-y-0.5">
                  {slices.map((s) => (
                    <li
                      key={s.person.userId}
                      className={`flex items-center gap-1.5 -mx-1.5 px-1.5 rounded ${
                        s.person.userId === spunId ? "bg-accent/20 text-foreground font-semibold" : ""
                      }`}
                    >
                      <Dot color={s.person.color} />
                      <span className="truncate">{s.person.name}</span>
                      <span className="ml-auto font-mono">{s.percent}%</span>
                    </li>
                  ))}
                </ul>
                <button
                  onClick={spin}
                  disabled={spinning}
                  className="w-full py-2 text-sm font-medium rounded-lg border border-accent text-accent hover:bg-accent/10 transition-colors disabled:opacity-40"
                >
                  {spunId ? "Spin again" : "Spin for it"}
                </button>
              </div>
            </div>
          </div>

          {/* Stays in reach while the rest scrolls */}
          <div className="sticky -bottom-4 z-20 -mx-4 -mb-4 px-4 py-3 bg-card border-t border-border">
            <button
              onClick={use}
              disabled={spinning}
              className="w-full py-3 bg-accent text-white font-medium rounded-lg transition-colors hover:bg-accent/90 disabled:opacity-40"
            >
              {spinning ? "Spinning..." : `Start an entry with ${payer.name} paying`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function SettleTab({ balances, onClose }: { balances: Balance[]; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const plan = settleUpPlan(balances);
  const person = (id: number) => balances.find((b) => b.userId === id)!;

  if (plan.length === 0) {
    return <p className="text-sm text-muted text-center py-6">Everyone is square. Nothing to pay.</p>;
  }

  const copy = async () => {
    const text = plan
      .map((t) => `${person(t.fromUserId).name} pays ${person(t.toUserId).name} ${centsToDisplay(t.amountCents)}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked by the browser: the list is still there to read out
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        {plan.length} {plan.length === 1 ? "payment" : "payments"} would bring everyone to $0.00. Tap one to record it
        once it&apos;s paid.
      </p>
      <div className="space-y-2">
        {plan.map((t) => {
          const from = person(t.fromUserId);
          const to = person(t.toUserId);
          return (
            <button
              key={`${t.fromUserId}-${t.toUserId}`}
              onClick={() => {
                requestPrefill({
                  type: "settlement",
                  item: "e-Transfer",
                  hint: `Settling up: ${from.name} pays ${to.name}. Change the method if it wasn't an e-Transfer.`,
                  fromUserId: t.fromUserId,
                  toUserId: t.toUserId,
                  amountCents: t.amountCents,
                });
                onClose();
              }}
              className="w-full flex items-center gap-2 bg-background rounded-lg px-3 py-3 text-sm text-left hover:bg-card-hover transition-colors"
            >
              <Dot color={from.color} />
              <span className="font-medium">{from.name}</span>
              <svg className="w-4 h-4 text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-label="pays">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
              </svg>
              <Dot color={to.color} />
              <span className="font-medium">{to.name}</span>
              <span className="ml-auto font-mono font-semibold">{centsToDisplay(t.amountCents)}</span>
            </button>
          );
        })}
      </div>
      <button
        onClick={copy}
        className="w-full py-2 text-sm font-medium rounded-lg border border-border text-muted hover:text-foreground hover:border-muted transition-colors"
      >
        {copied ? "Copied" : "Copy as text"}
      </button>
    </div>
  );
}
