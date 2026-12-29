"use client";

import { useState } from "react";
import Link from "next/link";
import { UNCATEGORISED, isCategory } from "@/lib/categories";
import { filtersToQuery } from "@/lib/transaction-filters";
import {
  categoryColour, comparisonFigures, monthPeaks, MONTHS, stackScale, type CategoryYear,
} from "@/lib/category-stats";

const money = (cents: number) => (cents / 100).toLocaleString("en-CA", { style: "currency", currency: "CAD" });
const expenses = (n: number) => n === 1 ? "1 expense" : `${n} expenses`;

function EntryCount({ count }: { count: number }) {
  return <span className="whitespace-nowrap">
    <span className="min-[380px]:hidden">{count}×</span>
    <span className="max-[379px]:sr-only">{expenses(count)}</span>
  </span>;
}

function Dot({ name }: { name: string }) {
  return <span aria-hidden className="inline-block size-2.5 rounded-[3px] shrink-0" style={{ backgroundColor: categoryColour(name) }} />;
}

export default function CategoryTrends({ report }: { report: CategoryYear }) {
  const { months, categories, year, comparison, awards } = report;
  const [metric, setMetric] = useState<"count" | "amountCents">("amountCents");
  const [chosen, setChosen] = useState<number | null>(null);
  const { highest, busiest } = monthPeaks(months);
  if (!highest) return null;
  const counting = metric === "count";
  const month = chosen === null ? (counting ? busiest : highest) : months[chosen];
  const index = months.indexOf(month);
  const { above, span } = stackScale(months, metric);
  const zero = above / span * 100;
  const from = month.key + "-01";
  const to = new Date(Date.UTC(year, index + 1, 0)).toISOString().slice(0, 10);
  const driver = comparison?.driver;
  const figures = comparison && comparisonFigures(comparison);
  const yearTotal = months.reduce((a, m) => a + m.spentCents, 0);
  const percent = yearTotal > 0 && categories.every(row => row.amountCents >= 0);
  const formatChange = (v: number) => (v > 0 ? "+" : "") + money(v);
  return (
    <section className="bg-card rounded-xl p-4 md:p-6 tabular-nums" aria-label="Monthly category trends">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p className="text-xs text-muted mb-1">{year} · Main ledger</p>
          <h2 className="font-semibold text-lg leading-tight">Monthly breakdown</h2>
        </div>
        <div className="inline-flex p-1 rounded-lg bg-background gap-1" role="group" aria-label="Chart metric">
          {(["amountCents", "count"] as const).map(key => (
            <button type="button" key={key} aria-pressed={metric === key}
              className={`rounded-md px-3 py-2 text-xs font-medium ${metric === key ? "bg-card-hover text-foreground" : "text-muted hover:text-foreground"}`}
              onClick={() => setMetric(key)}>
              {key === "count" ? "Expenses" : "Amount"}
            </button>
          ))}
        </div>
      </div>
      <div className="relative mt-6 ml-10 mb-2">
        <div aria-hidden className="absolute inset-0 bottom-7">
          {[0, 0.5, 1].map(f => {
            const tick = above - f * span;
            if (counting && tick % 1 !== 0) return null;
            return (
              <div key={f} className="absolute w-full border-t border-border" style={{ top: f * 100 + "%" }}>
                <span className="absolute right-full pr-2 -translate-y-1/2 text-[10px] text-muted">
                  {counting ? tick : (tick < 0 ? "−" : "") + "$" + Math.round(Math.abs(tick) / 100)}
                </span>
              </div>
            );
          })}
          <div className="absolute w-full border-t border-muted/60" style={{ top: zero + "%" }} />
        </div>
        <div className="relative grid grid-cols-12" role="group" aria-label="Choose a month">
          {months.map((m, i) => {
            let up = zero, down = zero;
            const label = `${MONTHS[i]} · ${money(m.spentCents)} · ${expenses(m.count)}`;
            return (
              <button key={m.key} type="button" aria-pressed={m === month} aria-label={label} title={label}
                className="group min-w-0" onClick={() => setChosen(i)}
                onKeyDown={(e) => {
                  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
                  e.preventDefault();
                  const next = (i + (e.key === "ArrowLeft" ? 11 : 1)) % 12;
                  setChosen(next);
                  (e.currentTarget.parentElement?.children[next] as HTMLButtonElement)?.focus();
                }}>
                <span aria-hidden className={`mx-auto relative block h-36 sm:h-44 w-[72%] max-w-12 rounded-t-md overflow-hidden group-hover:opacity-100 ${m === month ? "bg-foreground/10 opacity-100" : "opacity-65"}`}>
                  {categories.map(c => {
                    const value = m.categories.find(r => r.name === c.name)?.[metric] ?? 0;
                    if (!value) return null;
                    const h = Math.abs(value) / span * 100;
                    const top = value > 0 ? (up -= h) : down;
                    if (value < 0) down += h;
                    return <span key={c.name} className="absolute inset-x-0" style={{
                      backgroundColor: categoryColour(c.name), height: h + "%", top: top + "%",
                    }} />;
                  })}
                </span>
                <span className={`block h-7 leading-7 text-[10px] sm:text-xs sm:leading-7 ${m === month ? "font-bold underline underline-offset-4" : "text-muted"}`}>
                  <span className="min-[365px]:hidden">{m.label[0]}</span><span className="max-[364px]:hidden">{m.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div aria-live="polite">
        <div className="flex items-baseline gap-2 border-y border-border py-3 text-sm font-semibold">
          <h3 className="max-[360px]:text-xs">{MONTHS[index]} {year}</h3>
          <span className="ml-auto text-xs text-muted font-normal">{counting ? money(month.spentCents) : expenses(month.count)}</span>
          <span>{counting ? expenses(month.count) : money(month.spentCents)}</span>
        </div>
        <ul className="py-1">
          {[...month.categories].sort((a, b) => b[metric] - a[metric]).map(row => {
            const category = isCategory(row.name) ? row.name : row.name === UNCATEGORISED ? "none" : undefined;
            return (
              <li key={row.name}>
                <Link className="flex items-center gap-2 max-[380px]:gap-1.5 py-2 text-[13px] max-[380px]:text-xs hover:bg-card-hover rounded-md"
                  href={"/transactions?" + filtersToQuery({ category, from, to, type: "expense" })}>
                  <Dot name={row.name} /><span>{row.name}</span>
                  <span className="ml-auto text-xs text-muted">{counting ? money(row.amountCents) : <EntryCount count={row.count} />}</span>
                  <span className="font-semibold text-right min-w-14 max-[379px]:min-w-0">{counting ? <EntryCount count={row.count} /> : money(row.amountCents)}</span>
                  <span aria-hidden className="text-muted">›</span>
                </Link>
              </li>
            );
          })}
        </ul>
        {!month.count && <p className="py-2 text-sm text-muted">No expenses recorded.</p>}
      </div>
      <div className="mt-1 pt-4 border-t border-border">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">{year} by category</h3>
          <span className="text-sm font-semibold">{money(yearTotal)}</span>
        </div>
        <ul className="mt-3 space-y-2">
          {categories.map(row => (
            <li key={row.name} className="flex items-center text-xs gap-2">
              <Dot name={row.name} /><span>{row.name}</span>
              <span className="ml-auto text-muted">{row.count}×</span>
              <span className="w-[68px] max-[360px]:w-auto text-right">{money(row.amountCents)}</span>
              {percent && <span className="w-8 text-muted text-right">{Math.round(100 * row.amountCents / yearTotal)}%</span>}
            </li>
          ))}
        </ul>
      </div>
      {comparison && driver && figures && (
        <div className="bg-background p-3 mt-4 rounded-lg">
          <div className="flex items-baseline gap-2 justify-between text-sm font-semibold">
            <h3>{year} vs {year - 1}{report.cutoff !== "12-31" && " · YTD"}</h3>
            <span>{formatChange(comparison.delta)}</span>
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs">
            <Dot name={driver.name} />
            <span>{driver.name}</span>
            <span className="ml-auto">{formatChange(driver.change)}</span>
          </div>
          <dl className="mt-3 flex flex-wrap gap-y-2 gap-x-6 text-xs">
            <div>
              <dt className="text-muted">Expenses</dt>
              <dd className="mt-1">{driver.before.count} → {driver.now.count}</dd>
            </div>
            {figures.beforeAverage !== null && figures.nowAverage !== null && (
              <div>
                <dt className="text-muted">Avg. bill</dt>
                <dd className="mt-1">{money(figures.beforeAverage)} → {money(figures.nowAverage)}</dd>
              </div>
            )}
          </dl>
        </div>
      )}
      {awards.length > 0 && (
        <div className="mt-5 pt-4 border-t border-border">
          <h3 className="text-sm font-semibold">Category awards · {year}</h3>
          <ul className="mt-2 grid sm:grid-cols-2 gap-2">
            {awards.map(award => {
              const tile = (
                <>
                  <span className="flex gap-2 items-center text-xs text-muted"><Dot name={award.category} />{award.title}</span>
                  <span className="flex items-baseline justify-between gap-3 mt-1 text-[13px]">
                    <span className="break-words min-w-0">{award.item}</span><b>{money(award.amountCents)}</b>
                  </span>
                </>
              );
              return <li key={award.title} className="bg-background rounded-lg">
                {award.id ? <Link className="block p-3 rounded-lg hover:bg-card-hover" href={`/transactions?id=${award.id}`}>{tile}</Link> : <div className="p-3">{tile}</div>}
              </li>;
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
