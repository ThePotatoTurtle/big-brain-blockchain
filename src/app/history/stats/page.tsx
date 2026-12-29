import Link from "next/link";
import HistoryTabs from "@/components/HistoryTabs";
import CategoryTrends from "@/components/CategoryTrends";
import { getGroupStats, type GroupStats } from "@/lib/group-stats";
import { USERS, getUserById } from "@/lib/users";
import { formatDate } from "@/lib/utils";

export const dynamic = "force-dynamic";

const MONTHS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

const nameOf = (id: number) => getUserById(id)?.name ?? "?";

/** Whole dollars: these are totals to compare, not amounts to pay. */
function dollars(cents: number): string {
  return `${cents < 0 ? "-" : ""}$${Math.round(Math.abs(cents) / 100).toLocaleString("en-US")}`;
}

/** A tint of the theme's accent, stronger for bigger values. */
function heat(value: number, max: number): string {
  if (value <= 0 || max <= 0) return "var(--background)";
  const strength = Math.round(15 + 70 * Math.sqrt(value / max));
  return `color-mix(in srgb, var(--accent) ${strength}%, var(--background))`;
}

function Card({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="bg-card rounded-xl p-4 md:p-6">
      <h2 className="text-sm font-semibold text-muted uppercase tracking-wider">{title}</h2>
      {note && <p className="text-xs text-muted mt-1">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Dot({ userId }: { userId: number }) {
  return (
    <span
      className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-foreground/20"
      style={{ backgroundColor: getUserById(userId)?.color }}
    />
  );
}

/** The silly part: one line per title, skipped when there's nobody to give it to. */
function awards(s: GroupStats): { icon: string; title: string; who: string; why: string; href?: string }[] {
  const top = (score: (p: GroupStats["people"][number]) => number) =>
    [...s.people].sort((a, b) => score(b) - score(a))[0];
  /** Everyone level with the winner gets the title too. */
  const names = (score: (p: GroupStats["people"][number]) => number) => {
    const best = score(top(score));
    const all = s.people.filter((p) => score(p) === best).map((p) => nameOf(p.userId));
    return all.length > 3 ? `${all.slice(0, 2).join(", ")} +${all.length - 2}` : all.join(" & ");
  };
  const out: ReturnType<typeof awards> = [];

  const bank = top((p) => p.frontedCents - p.shareCents);
  if (bank.frontedCents > bank.shareCents) {
    out.push({
      icon: "🏦",
      title: "The Bank",
      who: nameOf(bank.userId),
      why: `${dollars(bank.frontedCents - bank.shareCents)} above own share`,
    });
  }
  const there = top((p) => p.entries);
  if (there.entries > 0) {
    out.push({
      icon: "📍",
      title: "Always There",
      who: names((p) => p.entries),
      why: `${there.entries} / ${s.entries} expenses`,
    });
  }
  const red = top((p) => p.daysInDebt);
  if (red.daysInDebt > 0) {
    out.push({
      icon: "🩸",
      title: "Seeing Red",
      who: names((p) => p.daysInDebt),
      why: `${Math.round((100 * red.daysInDebt) / red.days)}% of days below zero`,
    });
  }
  const pair = s.pairs[0];
  if (pair) {
    const level = s.pairs.filter((p) => p.count === pair.count).slice(1);
    out.push({
      icon: "🤝",
      title: "Inseparable",
      who: `${nameOf(pair.a)} & ${nameOf(pair.b)}`,
      why:
        `${pair.count} shared expenses` +
        (level.length === 1
          ? ` · Tied with ${nameOf(level[0].a)} & ${nameOf(level[0].b)}`
          : level.length > 1
            ? ` · ${level.length + 1} pairs tied`
            : ""),
    });
  }
  if (s.biggestShare) {
    out.push({
      icon: "🐋",
      title: "The Whale",
      who: nameOf(s.biggestShare.userId),
      why: `${dollars(s.biggestShare.amountCents)} on ${s.biggestShare.item}`,
      href: `/transactions?id=${s.biggestShare.id}`,
    });
  }
  if (s.busiestDay && s.busiestDay.count > 1) {
    out.push({
      icon: "🌪️",
      title: "Busiest Day",
      who: formatDate(s.busiestDay.date),
      why: `${s.busiestDay.count} expenses, ${dollars(s.busiestDay.amountCents)}`,
      href: `/transactions?from=${s.busiestDay.date}&to=${s.busiestDay.date}`,
    });
  }
  return out;
}

export default async function StatsPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  const { year } = await searchParams;
  const s = await getGroupStats(/^\d{4}$/.test(year ?? "") ? Number(year) : null);

  const maxMonth = Math.max(...s.calendar.flatMap((y) => y.months.map((m) => m.spentCents)), 0);
  const pairCount = new Map(s.pairs.map((p) => [`${p.a}-${p.b}`, p.count]));
  const together = (a: number, b: number) => pairCount.get(a < b ? `${a}-${b}` : `${b}-${a}`) ?? 0;
  const maxPair = s.pairs[0]?.count ?? 0;
  const people = [...s.people].sort((a, b) => b.frontedCents - a.frontedCents);
  const maxPerson = Math.max(...people.map((p) => Math.max(p.frontedCents, p.shareCents)), 1);
  const places = s.places.slice(0, 8);
  const titles = awards(s);

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 space-y-4">
      <HistoryTabs active="stats" />

      {/* Period */}
      <div className="flex flex-wrap gap-2">
        {[null, ...s.years].map((y) => (
          <Link
            key={y ?? "all"}
            href={y ? `/history/stats?year=${y}` : "/history/stats"}
            aria-current={y === s.year ? "true" : undefined}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
              y === s.year ? "bg-accent/20 text-accent" : "bg-card text-muted hover:text-foreground"
            }`}
          >
            {y ?? "All time"}
          </Link>
        ))}
      </div>

      {s.entries === 0 ? (
        <p className="bg-card rounded-xl p-8 text-center text-muted">No expenses in this period.</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {[
              { label: "Spent", value: dollars(s.spentCents) },
              { label: "Expenses", value: String(s.entries) },
              { label: "Average", value: dollars(s.spentCents / s.entries) },
            ].map((t) => (
              <div key={t.label} className="bg-card rounded-xl p-3 sm:p-4">
                <p className="text-xs text-muted">{t.label}</p>
                <p className="text-xl font-semibold mt-0.5">{t.value}</p>
              </div>
            ))}
          </div>

          <CategoryTrends report={s.categoryReport} key={s.categoryReport.year} />
          <Card title="Awards">
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
              {titles.map((a) => {
                const body = (
                  <>
                    <p className="text-xs text-muted">
                      <span aria-hidden="true">{a.icon}</span> {a.title}
                      {a.href && <span aria-hidden="true"> ›</span>}
                    </p>
                    <p className="text-sm font-semibold mt-1">{a.who}</p>
                    <p className="text-xs text-muted mt-0.5 line-clamp-2">{a.why}</p>
                  </>
                );
                return a.href ? (
                  <Link key={a.title} href={a.href} className="bg-background rounded-lg p-3 hover:bg-card-hover transition-colors">
                    {body}
                  </Link>
                ) : (
                  <div key={a.title} className="bg-background rounded-lg p-3">{body}</div>
                );
              })}
            </div>
          </Card>
        </>
      )}

      <Card title="Expenses by month">
        <div className="flex items-center justify-end gap-1 text-[11px] text-muted mb-2">
          Less spent
          {[0, 0.1, 0.35, 0.65, 1].map(n => (
            <span key={n} aria-hidden className="size-3 rounded-sm" style={{ backgroundColor: heat(n, 1) }} />
          ))}
          More spent
        </div>
        <div className="grid gap-1" style={{ gridTemplateColumns: "2.25rem repeat(12, minmax(0, 1fr))" }}>
          <span />
          {MONTHS.map((m, i) => (
            <span key={i} className="text-[11px] text-muted text-center">{m}</span>
          ))}
          {s.calendar.map(({ year: y, months }) => (
            <div key={y} className="contents">
              <span className={`text-[11px] self-center ${y === s.year ? "text-foreground font-semibold" : "text-muted"}`}>{y}</span>
              {months.map((m, i) => {
                const mm = String(i + 1).padStart(2, "0");
                const end = new Date(Date.UTC(y, i + 1, 0)).getUTCDate();
                const when = new Date(Date.UTC(y, i, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
                const label = `${when}: ${dollars(m.spentCents)} over ${m.count} ${m.count === 1 ? "expense" : "expenses"}`;
                return m.count === 0 ? (
                  <span key={i} title={`${when}: nothing`} className="h-8 rounded bg-background" />
                ) : (
                  <Link
                    key={i}
                    href={`/transactions?type=expense&from=${y}-${mm}-01&to=${y}-${mm}-${end}`}
                    title={label}
                    aria-label={label}
                    className={`h-8 rounded flex items-center justify-center text-[11px] font-medium hover:ring-2 hover:ring-foreground/60 ${
                      s.year !== null && y !== s.year ? "opacity-40" : ""
                    }`}
                    style={{ backgroundColor: heat(m.spentCents, maxMonth) }}
                  >
                    {m.count}
                  </Link>
                );
              })}
            </div>
          ))}
        </div>
      </Card>

      {s.entries > 0 && (
        <>
          <Card title="Shared expenses by pair">
            <div className="grid gap-1" style={{ gridTemplateColumns: "3.25rem repeat(7, minmax(0, 1fr))" }}>
              <span />
              {USERS.map((u) => (
                <span key={u.id} className="text-[11px] text-muted text-center truncate">
                  <span className="sm:hidden">{u.name.slice(0, 3)}</span>
                  <span className="hidden sm:inline">{u.name}</span>
                </span>
              ))}
              {USERS.map((row) => (
                <div key={row.id} className="contents">
                  <span className="text-xs self-center truncate">{row.name}</span>
                  {USERS.map((col) => {
                    if (row.id === col.id) return <span key={col.id} />;
                    const n = together(row.id, col.id);
                    return (
                      <span
                        key={col.id}
                        title={`${row.name} and ${col.name}: ${n}`}
                        className="h-8 rounded flex items-center justify-center text-[11px] font-medium"
                        style={{ backgroundColor: heat(n, maxPair) }}
                      >
                        {n || ""}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          </Card>

          <Card title="Paid up front vs. own share" note={s.estimatedSplits
            ? `${s.estimatedSplits} estimated ${s.estimatedSplits === 1 ? "split" : "splits"}`
            : undefined}>
            <div className="flex gap-4 text-xs text-muted mb-3">
              <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm bg-accent" />Paid up front</span>
              <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm bg-muted" />Own share</span>
            </div>
            <div className="space-y-3">
              {people.map((p) => (
                <div key={p.userId} className="flex items-center gap-3">
                  <span className="w-20 flex items-center gap-2 text-sm"><Dot userId={p.userId} />{nameOf(p.userId)}</span>
                  <div className="flex-1 min-w-0 space-y-0.5">
                    {[
                      { cents: p.frontedCents, className: "bg-accent" },
                      { cents: p.shareCents, className: "bg-muted" },
                    ].map((bar) => (
                      <div key={bar.className} className="flex items-center gap-2">
                        <div className="flex-1">
                          <div
                            className={`h-2 rounded-r ${bar.className}`}
                            style={{ width: `${(100 * Math.max(bar.cents, 0)) / maxPerson}%` }}
                          />
                        </div>
                        <span className="w-14 text-right font-mono text-[11px] text-muted">{dollars(bar.cents)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {places.length > 0 && (
            <Card title="Recurring items">
              <ol className="space-y-1">
                {places.map((p, i) => (
                  <li key={p.name}>
                    <Link
                      href={`/transactions?q=${encodeURIComponent(p.name)}`}
                      className="flex items-center gap-3 -mx-2 px-2 py-1.5 rounded-lg text-sm hover:bg-background transition-colors"
                    >
                      <span className="w-4 text-xs text-muted text-right">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{p.name}</span>
                        <span className="block text-xs text-muted">Last {formatDate(p.lastDate)}</span>
                      </span>
                      <span className="text-right shrink-0">
                        <span className="block font-semibold">{p.count} days</span>
                        <span className="block font-mono text-xs text-muted">{dollars(p.amountCents)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
