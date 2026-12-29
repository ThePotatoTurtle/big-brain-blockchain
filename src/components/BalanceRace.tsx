"use client";

import { useEffect, useRef, useState } from "react";
import { USERS, getUserColor } from "@/lib/users";
import { centsToDisplay } from "@/lib/utils";
import type { BalanceHistoryPoint } from "@/lib/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAY_MS = 25_000; // the whole history, start to finish
const ROW_PX = 36;
/** The scale never zooms in further than this, so early pennies don't fill the bar. */
const MIN_SCALE_CENTS = 5000;

const dayOf = (iso: string) => Math.round(new Date(`${iso}T00:00:00Z`).getTime() / DAY_MS);

function dayLabel(day: number): string {
  return new Date(day * DAY_MS).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Everyone's balance on any day since the ledger started: drag the slider to a
 * date, or press play and watch the order change. Runs up to `today`, which can
 * be later than the newest entry.
 */
export default function BalanceRace({ data, today }: { data: BalanceHistoryPoint[]; today: string }) {
  const days = data.map((p) => dayOf(p.date));
  const first = days[0] ?? 0;
  const last = Math.max(days[days.length - 1] ?? 0, dayOf(today));
  const [day, setDay] = useState(last);
  const [playing, setPlaying] = useState(false);
  const startFrom = useRef(first);

  useEffect(() => {
    if (!playing) return;
    const from = startFrom.current;
    const duration = Math.max(1, PLAY_MS * ((last - from) / Math.max(last - first, 1)));
    let began: number | null = null;
    let frame = requestAnimationFrame(function step(now) {
      began ??= now;
      const done = Math.min((now - began) / duration, 1);
      setDay(Math.round(from + (last - from) * done));
      if (done < 1) frame = requestAnimationFrame(step);
      else setPlaying(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, first, last]);

  if (!data.length || first >= last) return null;

  // The newest snapshot on or before the chosen day
  let index = 0;
  while (index + 1 < days.length && days[index + 1] <= day) index++;
  const point = data[index];
  const rows = USERS.map((u) => ({ ...u, cents: Number(point[u.name] ?? 0) }));
  const ranked = [...rows].sort((a, b) => b.cents - a.cents || a.id - b.id);
  const rankOf = new Map(ranked.map((r, i) => [r.id, i]));
  const scale = Math.max(...rows.map((r) => Math.abs(r.cents)), MIN_SCALE_CENTS);

  const togglePlay = () => {
    if (!playing) {
      // Pressing play at the end starts over
      startFrom.current = day >= last ? first : day;
      setDay(startFrom.current);
    }
    setPlaying(!playing);
  };

  return (
    <div className="bg-card rounded-xl p-4 md:p-6">
      <div className="flex flex-wrap items-baseline justify-between mb-4">
        <h2 className="text-sm font-semibold text-muted uppercase tracking-wider">Time machine</h2>
        <p className="font-mono text-lg font-semibold">{dayLabel(day)}</p>
      </div>

      <div className="relative isolate" style={{ height: USERS.length * ROW_PX }}>
        {/* Kept in a fixed order in the page and moved into place, so they slide */}
        {rows.map((r) => {
          const rank = rankOf.get(r.id) ?? 0;
          return (
            <div
              key={r.id}
              // Solid, so two rows trading places don't print over each other
              className="absolute inset-x-0 top-0 bg-card transition-transform duration-300 ease-out"
              style={{ height: ROW_PX, zIndex: USERS.length - rank, transform: `translateY(${rank * ROW_PX}px)` }}
            >
              <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
              {/* One bar each way: crossing zero empties one and fills the other */}
              {[
                { cents: -r.cents, side: "right-1/2 bg-negative rounded-l" },
                { cents: r.cents, side: "left-1/2 bg-positive rounded-r" },
              ].map((bar) => (
                <div
                  key={bar.side}
                  className={`absolute top-1.5 bottom-1.5 transition-[width] duration-300 ease-out ${bar.side}`}
                  style={{ width: `${(Math.max(bar.cents, 0) / scale) * 50}%`, opacity: 0.7 }}
                />
              ))}
              {/* The label sits on the empty side of the zero line, clear of the bar */}
              <div
                className={`absolute inset-y-0 flex items-center gap-2 px-2 text-sm max-[415px]:text-xs max-[415px]:gap-1 max-[415px]:px-1 ${
                  r.cents < 0 ? "left-1/2" : "right-1/2 flex-row-reverse"
                }`}
              >
                <span
                  className="max-[415px]:hidden w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-foreground/20"
                  style={{ backgroundColor: getUserColor(r.id) }}
                />
                <span className="font-medium">{r.name}</span>
                <span className="font-mono text-xs text-muted">
                  {r.cents > 0 ? "+" : ""}
                  {centsToDisplay(r.cents)}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-3 mt-4">
        <button
          onClick={togglePlay}
          aria-label={playing ? "Pause" : "Play"}
          className="w-10 h-10 shrink-0 rounded-full bg-accent text-white flex items-center justify-center hover:bg-accent/90 transition-colors"
        >
          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
            {playing ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="M7 4l13 8-13 8z" />}
          </svg>
        </button>
        <input
          type="range"
          min={first}
          max={last}
          value={day}
          onChange={(e) => {
            setPlaying(false);
            setDay(Number(e.target.value));
          }}
          aria-label="Date"
          aria-valuetext={dayLabel(day)}
          className="flex-1 min-w-0 accent-accent [color-scheme:dark] rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-offset-4 focus-visible:ring-offset-card"
        />
      </div>
    </div>
  );
}
