import { Resvg } from "@resvg/resvg-js";
import { getUserById, getUserColor } from "@/lib/users";
import { symlogAxis, symlogT } from "@/lib/chart-scale";
import { fitText, textPath, textWidth, type Anchor } from "@/lib/svg-text";
import type { ReviewStats } from "@/lib/review";
import { categoryColour, comparisonFigures, monthlyAverage, monthPeaks, MONTHS, stackScale } from "@/lib/category-stats";
import { NOT_SPENDING, UNCATEGORISED } from "@/lib/categories";

/**
 * Draws the "month in review" and "year in review" cards as PNGs.
 *
 * Both cards are built from the same blocks (hero number, stat tiles, bar
 * lists, balance bars, chart); a card is just a list of rows of blocks. Themes
 * only change colours and how the header and the cards are drawn.
 */

export interface ReviewTheme {
  bg: string;
  /** Card background; null draws a divider line above each block instead. */
  card: string | null;
  cardStroke: string | null;
  text: string;
  muted: string;
  /** Dividers, bar tracks, chart grid. */
  line: string;
  accent: string;
  positive: string;
  negative: string;
  header: "plain" | "band" | "rule";
  /** Gradient stops for the "band" header. */
  band?: string[];
}

const SITE = {
  positive: "#10B981",
  negative: "#EF4444",
  text: "#F1F5F9",
  muted: "#94A3B8",
};

export const REVIEW_THEMES = {
  /** The site's Midnight theme as-is: slate cards, blue accent, mixed bar colours. */
  slate: {
    ...SITE,
    bg: "#0F172A",
    card: "#1E293B",
    cardStroke: null,
    line: "#334155",
    accent: "#3B82F6",
    header: "plain",
  },
  /** Blue gradient banner and outlined cards. */
  blue: {
    ...SITE,
    bg: "#0F172A",
    card: "#172033",
    cardStroke: "#334155",
    line: "#334155",
    accent: "#60A5FA",
    header: "band",
    band: ["#1D4ED8", "#3B82F6", "#06B6D4"],
  },
  /** Lighter slate-grey page with dark inset cards and a warm amber accent. */
  amber: {
    ...SITE,
    bg: "#1E293B",
    card: "#0F172A",
    cardStroke: null,
    line: "#334155",
    accent: "#F59E0B",
    header: "rule",
  },
  /** No cards, just dividers. Violet to pink accent. */
  flat: {
    ...SITE,
    bg: "#0F172A",
    card: null,
    cardStroke: null,
    line: "#334155",
    accent: "#A78BFA",
    header: "band",
    band: ["#7C3AED", "#DB2777"],
  },
} satisfies Record<string, ReviewTheme>;

export type ReviewThemeName = keyof typeof REVIEW_THEMES;

export interface ReviewImageOptions {
  theme?: ReviewThemeName;
  /**
   * "dashboard" is wide with two columns; "story" is one narrow column.
   * "pages" is the narrow column cut into images of identical size, each short
   * enough that Discord shows it at full width instead of shrinking it.
   */
  layout?: "dashboard" | "story" | "pages";
  /** Add the balance-history chart at the bottom. */
  chart?: boolean;
  /** Split the card into this many images of the same width, to post one after another. */
  parts?: number;
}

/* ------------------------------ formatting ------------------------------ */

const money = (cents: number) =>
  `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
const signed = (cents: number) => `${cents > 0 ? "+" : ""}${money(cents)}`;
const wholeDollars = (cents: number) =>
  `${cents < 0 ? "-" : ""}$${Math.round(Math.abs(cents) / 100).toLocaleString("en-US")}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const userName = (id: number) => getUserById(id)?.name ?? "?";

function shortDate(isoDate: string, withYear = false): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

function tripTotal(currency: string, amount: number): string {
  if (currency === "CAD") return money(amount);
  if (currency === "JPY") return `¥${amount.toLocaleString("en-US")}`;
  return `${(amount / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} ${currency}`;
}

/* -------------------------------- blocks -------------------------------- */

/** A block draws itself with its top-left at (x, y) and `w` wide, and reports its height. */
type Block = (
  x: number,
  y: number,
  w: number,
  /** Height on offer when the card is taller than the block needs; blocks may spread out to use it. */
  fill?: number,
) => { svg: string; h: number };

/** Row spacing for a list of `n` rows: the usual `base`, opened up (to 1.6x at most) to use spare height. */
function pitchFor(base: number, n: number, fill?: number): number {
  if (!fill || n === 0) return base;
  return Math.min(base * 1.6, Math.max(base, (fill + 8) / n));
}

interface Cell {
  title?: string;
  flex?: number;
  /** Small stat tile: story layout keeps these two to a row. */
  tile?: boolean;
  block: Block;
}

const rect = (
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  r = 0,
  extra = "",
) =>
  `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${h.toFixed(1)}" rx="${r}" fill="${fill}"${extra}/>`;

function blocks(t: ReviewTheme, s: ReviewStats, compact: boolean) {
  const text = (
    str: string,
    x: number,
    y: number,
    size: number,
    fill = t.text,
    anchor: Anchor = "start",
    bold = false,
  ) => textPath(str, x, y, size, fill, anchor, { bold });
  const isYear = s.period.kind === "year";
  const singleCategory = !isYear && s.expenseCount === 1 && s.spentCents > 0 && s.categories[0]?.name !== UNCATEGORISED
    ? s.categories[0] : null;

  const hero: Block = (x, y, w) => {
    const out = [
      text(
        fitText(money(s.spentCents), 54, w),
        x,
        y + 50,
        54,
        t.text,
        "start",
        true,
      ),
    ];
    const counts = [plural(s.expenseCount, "expense")];
    if (singleCategory) counts.unshift(singleCategory.name);
    let h = 90;
    if (s.settlementCount > 0) {
      const settled = `${plural(s.settlementCount, "settlement")} · ${money(s.settledCents)}`;
      if (textWidth([...counts, settled].join("  ·  "), 16) <= w) counts.push(settled);
      else {
        out.push(text(settled, x, y + h + 16, 15, t.muted));
        h += 24;
      }
    }
    out.push(text(fitText(counts.join("  ·  "), 16, w), x, y + 82, 16, t.muted));
    for (const trip of s.trips) {
      const totals = trip.totals
        .map((x) => tripTotal(x.currency, x.amount))
        .join(" + ");
      out.push(
        text(
          fitText(`${trip.name} · ${totals}`, 15, w),
          x,
          y + h + 16,
          15,
          t.accent,
        ),
      );
      h += 24;
    }
    if (s.comparison) {
      const { delta, driver } = s.comparison;
      const { share, beforeAverage, nowAverage } = comparisonFigures(s.comparison);
      const year = Number(s.period.key);
      const prior = `vs ${year - 1}${s.inProgress ? " YTD" : ""}`;
      const side = textWidth(money(s.spentCents), 54) + textWidth(signed(delta), 21) + 32 <= w;
      if (side) {
        out.push(text(prior, x + w, y + 22, 13, t.muted, "end"),
          text(signed(delta), x + w, y + 50, 21, t.accent, "end", true));
      } else {
        out.push(text(`${signed(delta)} ${prior}`, x, y + h + 16, 15, t.accent));
        h += 24;
      }
      const change = [signed(driver.change), share].filter(Boolean).join("  ·  ");
      const py = y + h;
      out.push(rect(x, py + 7, w, 1, t.line),
        rect(x, py + 23, 10, 10, categoryColour(driver.name), 3),
        text(driver.name, x + 17, py + 33, 15, t.text, "start", true),
        text(w > 420 ? change : signed(driver.change), x + w, py + 33, 15, t.text, "end"));
      const avg = (v: number | null) => v === null ? "-" : money(v);
      const cols = [
        ["Year", "Expenses", "Avg. bill"],
        [String(year - 1), String(driver.before.count), avg(beforeAverage)],
        [String(year), String(driver.now.count), avg(nowAverage)],
      ];
      cols.forEach(([label, count, value], i) => {
        const cy = py + 57 + 20 * i;
        const colour = i === 2 ? t.text : t.muted;
        out.push(text(label, x, cy, 13, colour), text(count, x + w * 0.57, cy, 13, colour, "end"),
          text(value, x + w, cy, 13, colour, "end"));
      });
      h += 103;
    }
    return { svg: out.join(""), h };
  };

  const monthBars: Block = (x, y, w, fill) => {
    const { highest, busiest, quietest, active } = monthPeaks(s.months);
    const average = monthlyAverage(s.spentCents, active);
    if (!average) return { svg: text("No expenses", x, y + 20, 16, t.muted), h: 40 };
    const fullName = (m: typeof highest) => MONTHS[Number(m.key.slice(-2)) - 1];
    const out = [
      text(`Highest spend · ${fullName(highest)}`, x, y + 15, 16, t.text, "start", true),
      text(`${plural(highest.count, "expense")} · ${money(highest.spentCents)}`, x + w, y + 15, 15, t.text, "end", true),
      text(`Most expenses · ${fullName(busiest)}`, x, y + 39, 14, t.muted),
      text(String(busiest.count), x + w, y + 39, 14, t.muted, "end"),
    ];
    const legend: string[] = [];
    let left = 0, line = 0;
    for (const c of s.categories) {
      const lw = textWidth(c.name, 12) + 30;
      if (left + lw > w) {
        line++;
        left = 0;
      }
      legend.push(rect(x + left, 20 * line, 9, 9, categoryColour(c.name), 2),
        text(c.name, x + left + 14, 20 * line + 9, 12, t.muted));
      left += lw;
    }
    const legendH = (line + 1) * 20;
    const otherH = 54 + 36 + legendH + 62;
    const plotH = Math.max(100, (fill ?? 0) - otherH);
    const { above, span } = stackScale(s.months, "amountCents");
    const top = y + 54;
    const zero = top + plotH * above / span;
    const step = w / 12;
    const bw = step - 10;
    s.months.forEach((m, i) => {
      const bx = x + step * i + 5;
      out.push(rect(bx, top, bw, plotH, t.line, 4, ' opacity="0.28"'));
      let pos = zero, neg = zero;
      // Use the same stacking order each month, independent of monthly rank.
      for (const { name } of s.categories) {
        const cents = m.categories.find(c => c.name === name)?.amountCents;
        if (!cents) continue;
        const h = Math.abs(cents) * plotH / span;
        if (cents > 0) pos -= h;
        out.push(rect(bx, cents > 0 ? pos : neg, bw, h, categoryColour(name)));
        if (cents < 0) neg += h;
      }
      out.push(text(m.label, bx + bw / 2, top + plotH + 17, 12,
        m === highest ? t.text : t.muted, "middle", m === highest));
    });
    out.push(rect(x, zero - 0.5, w, 1, t.muted));
    let fy = top + plotH + 36;
    out.push(`<g transform="translate(0 ${fy})">${legend.join("")}</g>`);
    fy += legendH;
    out.push(rect(x, fy + 3, w, 1, t.line));
    const figures = [
      [average.label, money(average.cents)],
      ["Average expense", money(Math.round(s.spentCents / s.expenseCount))],
      ["Lowest spend", `${quietest.label} · ${money(quietest.spentCents)}`],
    ];
    figures.forEach(([label, value], i) => {
      const fx = x + (w / 3) * i;
      out.push(text(label.toUpperCase(), fx, fy + 25, 11, t.muted, "start", true),
        text(fitText(value, 16, w / 3 - 10), fx, fy + 49, 16, t.text, "start", true));
    });
    return { svg: out.join(""), h: otherH + plotH };
  };

  const tile =
    (value: string, lines: string[], color = t.text): Block =>
    (x, y, w) => {
      const out = [
        text(fitText(value, 22, w), x, y + 22, 22, color, "start", true),
      ];
      lines.forEach((line, i) =>
        out.push(text(fitText(line, 14, w), x, y + 46 + i * 20, 14, t.muted)),
      );
      return { svg: out.join(""), h: 30 + lines.length * 20 };
    };

  const categoryBars: Block = (x, y, w, fill) => {
    const rows = s.categories;
    const pitch = pitchFor(compact ? Math.min(44, 324 / rows.length) : 44, rows.length, fill);
    const max = Math.max(1, ...rows.map(r => Math.abs(r.amountCents)));
    const signedBars = rows.some(r => r.amountCents < 0);
    const percent = !signedBars && s.spentCents > 0;
    const out: string[] = [];
    rows.forEach((c, i) => {
      const ry = y + i * pitch;
      const count = plural(c.count, "expense");
      const size = w < 465 ? 13 : 15;
      const amountX = x + w - (percent ? 55 : 0);
      const countX = amountX - Math.max(105, textWidth(money(c.amountCents), size) + 20);
      const len = Math.abs(c.amountCents) / max * w / (signedBars ? 2 : 1);
      const zero = x + (signedBars ? w / 2 : 0);
      out.push(
        text(fitText(c.name, size, countX - x - textWidth(count, 13) - 12), x, ry + 15, size, t.text),
        text(count, countX, ry + 15, 13, t.muted, "end"),
        text(money(c.amountCents), amountX, ry + 15, size, t.text, "end", true),
        rect(x, ry + 23, w, 7, t.line, 3.5, ' opacity="0.5"'),
        rect(c.amountCents < 0 ? zero - len : zero, ry + 23, len, 7, categoryColour(c.name), 3.5),
      );
      if (percent) out.push(text(`${Math.round(c.amountCents * 100 / s.spentCents)}%`, x + w, ry + 15, 14, t.muted, "end"));
      if (signedBars) out.push(rect(zero, ry + 21, 1, 11, t.muted));
    });
    return { svg: out.join(""), h: rows.length * pitch - 5 };
  };

  const NAME_COL = 86;

  /** One bar per person, in their own colour. */
  const peopleBars =
    (rows: { userId: number; amountCents: number }[]): Block =>
    (x, y, w, fill) => {
      const pitch = pitchFor(32, rows.length, fill);
      if (rows.length === 0)
        return {
          svg: text("Nothing recorded.", x, y + 16, 15, t.muted),
          h: 24,
        };
      const max = Math.max(...rows.map(r => Math.abs(r.amountCents)), 1);
      const hasCredits = rows.some(r => r.amountCents < 0);
      const amountCol = 104;
      const barW = w - NAME_COL - amountCol;
      const scale = barW / (hasCredits ? 2 : 1) / max;
      const zero = x + NAME_COL + (hasCredits ? barW / 2 : 0);
      const out: string[] = [];
      rows.forEach((r, i) => {
        const ry = y + i * pitch;
        out.push(
          `<circle cx="${x + 6}" cy="${ry + 11}" r="5" fill="${getUserColor(r.userId)}"/>`,
          text(userName(r.userId), x + 18, ry + 16, 15, t.text),
          rect(x + NAME_COL, ry + 5, barW, 12, t.line, 6, ' opacity="0.5"'),
          rect(
            zero + Math.min(0, r.amountCents * scale),
            ry + 5,
            Math.abs(r.amountCents * scale),
            12,
            getUserColor(r.userId),
            6,
          ),
          text(money(r.amountCents), x + w, ry + 16, 15, t.text, "end"),
        );
      });
      return { svg: out.join(""), h: rows.length * pitch - 8 };
    };

  /** Signed amounts as bars either side of a zero line: red owes, green is owed. */
  const diverging =
    (rows: { userId: number; amountCents: number }[]): Block =>
    (x, y, w, fill) => {
      const pitch = pitchFor(32, rows.length, fill);
      if (rows.length === 0)
        return {
          svg: text("No balance moved.", x, y + 16, 15, t.muted),
          h: 24,
        };
      const max = Math.max(1, ...rows.map((r) => Math.abs(r.amountCents)));
      const amountCol = 112;
      const barW = w - NAME_COL - amountCol;
      const hasNeg = rows.some((r) => r.amountCents < 0);
      const hasPos = rows.some((r) => r.amountCents > 0);
      // Give the whole width to one side when every amount has the same sign
      const zero =
        x + NAME_COL + (hasNeg && hasPos ? barW / 2 : hasNeg ? barW : 0);
      const half = hasNeg && hasPos ? barW / 2 : barW;
      const out = [
        `<line x1="${zero}" y1="${y}" x2="${zero}" y2="${y + rows.length * pitch - 8}" stroke="${t.line}" stroke-width="1.5"/>`,
      ];
      rows.forEach((r, i) => {
        const ry = y + i * pitch;
        const len =
          r.amountCents === 0
            ? 0
            : Math.max(3, (Math.abs(r.amountCents) / max) * half);
        const color =
          r.amountCents < 0
            ? t.negative
            : r.amountCents > 0
              ? t.positive
              : t.muted;
        out.push(
          `<circle cx="${x + 6}" cy="${ry + 11}" r="5" fill="${getUserColor(r.userId)}"/>`,
          text(userName(r.userId), x + 18, ry + 16, 15, t.text),
          rect(
            r.amountCents < 0 ? zero - len : zero,
            ry + 5,
            len,
            12,
            color,
            4,
          ),
          text(signed(r.amountCents), x + w, ry + 16, 15, color, "end"),
        );
      });
      return { svg: out.join(""), h: rows.length * pitch - 8 };
    };

  const restaurants: Block = (x, y, w, fill) => {
    const rows = s.restaurants.slice(0, 5);
    if (rows.length === 0)
      return {
        svg: text("No named restaurants this time.", x, y + 16, 15, t.muted),
        h: 24,
      };
    const out: string[] = [];
    rows.forEach((p, i) => {
      const ry = y + i * pitchFor(32, rows.length, fill);
      const right = `${plural(p.count, "visit")}  ·  ${money(p.amountCents)}`;
      out.push(
        text(String(i + 1), x, ry + 16, 15, t.accent, "start", true),
        text(
          fitText(p.name, 15, w - 34 - textWidth(right, 14)),
          x + 22,
          ry + 16,
          15,
          t.text,
        ),
        text(right, x + w, ry + 16, 14, t.muted, "end"),
      );
    });
    return {
      svg: out.join(""),
      h: rows.length * pitchFor(32, rows.length, fill) - 8,
    };
  };

  const TRIP_H = s.trips.some((trip) => trip.topCategories.length > 0)
    ? 84
    : 62;
  const trips: Block = (x, y, w) => {
    const out: string[] = [];
    s.trips.forEach((trip, i) => {
      const ry = y + i * TRIP_H;
      const totals = trip.totals
        .map((x) => tripTotal(x.currency, x.amount))
        .join(" + ");
      const who = trip.memberIds.map(userName).join(", ");
      out.push(
        text(
          fitText(trip.name, 19, w - textWidth(totals, 19) - 20),
          x,
          ry + 20,
          19,
          t.text,
          "start",
          true,
        ),
        text(totals, x + w, ry + 20, 19, t.accent, "end", true),
        text(
          fitText(
            `${shortDate(trip.startDate)} - ${shortDate(trip.endDate)}  ·  ${who}`,
            14,
            w,
          ),
          x,
          ry + 44,
          14,
          t.muted,
        ),
      );
      if (trip.topCategories.length > 0) {
        const cats = trip.topCategories
          .map((c) => `${c.name} ${wholeDollars(c.amountCents)}`)
          .join("  ·  ");
        out.push(
          text(fitText(cats, 14, w), x, ry + 66, 14, t.muted),
        );
      }
    });
    return { svg: out.join(""), h: s.trips.length * TRIP_H - 12 };
  };

  /** Balance history, same symlog axis as the in-app chart. */
  const chart: Block = (x, y, w, fill) => {
    const ids = Object.keys(s.chart.byUser)
      .map(Number)
      .filter((id) => s.chart.byUser[id].some((v) => v !== 0));
    if (ids.length === 0)
      return {
        svg: text("No balances to chart.", x, y + 16, 15, t.muted),
        h: 24,
      };
    const out: string[] = [];

    // Legend, wrapping onto new lines as needed
    let lx = x;
    let ly = y + 12;
    for (const id of ids) {
      const values = s.chart.byUser[id];
      const label = `${userName(id)}  ${signed(values[values.length - 1])}`;
      const lw = 16 + textWidth(label, 13) + 22;
      if (lx + lw > x + w && lx > x) {
        lx = x;
        ly += 22;
      }
      out.push(
        `<circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${getUserColor(id)}"/>`,
        text(label, lx + 16, ly, 13, t.muted),
      );
      lx += lw;
    }

    const padL = 64;
    const top = ly + 22;
    const basePlotH = compact ? 190 : 250;
    const plotH =
      basePlotH + Math.max(0, (fill ?? 0) - (top - y + basePlotH + 26));
    const plotW = w - padL - 8;
    const ts = s.chart.dates.map((d) => Date.parse(`${d}T00:00:00Z`));
    const t0 = ts[0];
    const span = ts[ts.length - 1] - t0 || 1;
    const C = 5000; // linear within ±$50, log beyond
    let lo = 0;
    let hi = 0;
    for (const id of ids) {
      lo = Math.min(lo, ...s.chart.byUser[id]);
      hi = Math.max(hi, ...s.chart.byUser[id]);
    }
    const { domain, ticks } = symlogAxis(lo, hi, C, 9);
    const tLo = symlogT(domain[0], C);
    const tHi = symlogT(domain[1], C);
    const px = (time: number) => x + padL + ((time - t0) / span) * plotW;
    const py = (v: number) =>
      top + ((tHi - symlogT(v, C)) / (tHi - tLo || 1)) * plotH;

    // Near zero the lines can sit closer together than their labels are tall.
    // Zero and the larger amounts keep theirs.
    const labelled: number[] = [];
    for (const v of [...ticks].sort(
      (a, b) => Number(b === 0) - Number(a === 0) || Math.abs(b) - Math.abs(a),
    )) {
      if (labelled.every((other) => Math.abs(py(other) - py(v)) >= 13))
        labelled.push(v);
    }
    for (const v of ticks) {
      out.push(
        `<line x1="${x + padL}" y1="${py(v)}" x2="${x + padL + plotW}" y2="${py(v)}" stroke="${t.line}" stroke-width="${v === 0 ? 1.5 : 1}" stroke-dasharray="${v === 0 ? "6 3" : "3 3"}"/>`,
      );
      if (labelled.includes(v))
        out.push(
          text(wholeDollars(v), x + padL - 10, py(v) + 4, 12, t.muted, "end"),
        );
    }
    // A label at each month start that falls inside the window
    const cursor = new Date(t0);
    cursor.setUTCDate(1);
    while (cursor.getTime() <= ts[ts.length - 1]) {
      if (cursor.getTime() >= t0) {
        out.push(
          text(
            cursor.toLocaleDateString("en-US", {
              month: "short",
              timeZone: "UTC",
            }),
            px(cursor.getTime()),
            top + plotH + 20,
            12,
            t.muted,
            cursor.getTime() === t0 ? "start" : "middle",
          ),
        );
      }
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    for (const id of ids) {
      const values = s.chart.byUser[id];
      // Step line: a balance holds until the next entry moves it
      let d = `M ${px(ts[0]).toFixed(1)} ${py(values[0]).toFixed(1)}`;
      for (let i = 1; i < values.length; i++) {
        d += ` H ${px(ts[i]).toFixed(1)} V ${py(values[i]).toFixed(1)}`;
      }
      out.push(
        `<path d="${d}" fill="none" stroke="${getUserColor(id)}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`,
        `<circle cx="${px(ts[ts.length - 1]).toFixed(1)}" cy="${py(values[values.length - 1]).toFixed(1)}" r="4" fill="${getUserColor(id)}"/>`,
      );
    }
    return { svg: out.join(""), h: top + plotH + 26 - y };
  };

  const biggestTile = s.biggest
    ? tile(money(s.biggest.amountCents), [
        s.biggest.item,
        `${shortDate(s.biggest.date)} · Paid by ${s.biggest.payerIds.map(userName).join(" & ")}`,
      ])
    : tile("-", [s.expenseCount ? "No positive expenses" : "No expenses"]);
  const personTile = (row: ReviewStats["spenders"][number] | undefined) =>
    row ? tile(userName(row.userId), [money(row.amountCents)], getUserColor(row.userId)) : tile("-", []);
  const swing = s.swings[0];
  const swingTile = swing
    ? tile(
        userName(swing.userId),
        [`${signed(swing.lowCents)} to ${signed(swing.highCents)}`],
        getUserColor(swing.userId),
      )
    : tile("-", ["No balance moved"]);

  const spenderTile = personTile(s.spenders.find(p => p.amountCents > 0));
  const payerTile = personTile(s.payers.find(p => p.amountCents > 0));

  // Keep the four personal highlights together with the category awards
  // on a single landscape page, however many categories earned an award.
  const highlights: Block = (x, y, w, fill) => {
    const out: string[] = [];
    const cells: [string, Block][] = [
      ["Biggest expense", biggestTile], ["Biggest spender", spenderTile],
      ["Fronted the most", payerTile], ["Biggest balance swing", swingTile],
    ];
    const step = Math.max(100, ((fill ?? 0) - (s.awards.length ? 32 + s.awards.length * 25 : 0)) / 2);
    cells.forEach(([label, block], i) => {
      const px = x + (i % 2) * (w / 2 + 10);
      const py = y + Math.floor(i / 2) * step;
      out.push(text(label.toUpperCase(), px, py + 11, 11, t.muted, "start", true),
        block(px, py + 17, w / 2 - 16).svg);
    });
    let py = y + step * 2;
    if (s.awards.length) {
      out.push(rect(x, py, w, 1, t.line),
        text("CATEGORY AWARDS", x, py + 23, 12, t.muted, "start", true));
      py += 32;
      for (const award of s.awards) {
        const col = 202;
        out.push(rect(x, py + 6, 8, 8, categoryColour(award.category), 2),
          text(award.title, x + 16, py + 15, 14, t.text),
          text(fitText(award.item, 14, w - col - 104), x + col, py + 15, 14, t.muted),
          text(money(award.amountCents), x + w, py + 15, 14, t.text, "end", true));
        py += 25;
      }
    }
    return { svg: out.join(""), h: py - y };
  };

  const yearToDate: Block = (x, y, w) => {
    const row = s.yearToDate.find(c => c.name === singleCategory?.name)!;
    const label = `${row.name} · ${s.period.key.slice(0, 4)}`;
    return {
      svg: [
        rect(x, y + 6, 10, 10, categoryColour(row.name), 3),
        text(fitText(label, 15, w - 20), x + 20, y + 16, 15, t.text),
        text(money(row.amountCents), x, y + 52, 26, t.text, "start", true),
        text(plural(row.count, "expense"), x + w, y + 50, 15, t.muted, "end"),
      ].join(""), h: 60,
    };
  };
  const quietDetails: Block = (x, y, w, fill) => {
    const heading = yearToDate(x, y, w);
    const changes = diverging(s.changes)(x, y + 118, w, fill && fill - 118);
    return {
      svg: heading.svg + rect(x, y + 73, w, 1, t.line) +
        text("BALANCE CHANGES", x, y + 102, 12, t.muted, "start", true) + changes.svg,
      h: 118 + changes.h,
    };
  };
  const oneBill = singleCategory && s.biggest && s.spenders.length === 1;
  return {
    highlights,
    yearToDate,
    quietDetails,
    singleCategory,
    oneBill,
    purchase: s.biggest ? tile(s.biggest.item, [`${shortDate(s.biggest.date)} · Paid by ${s.biggest.payerIds.map(userName).join(" & ")}`]) : biggestTile,
    beneficiary: personTile(s.spenders[0]),
    isYear,
    hero,
    monthBars,
    categoryBars,
    peopleBars,
    diverging,
    restaurants,
    trips,
    chart,
    biggestTile,
    spenderTile,
  };
}

/** The rows of blocks that make up each card. */
function rowsFor(
  t: ReviewTheme,
  s: ReviewStats,
  withChart: boolean,
  compact: boolean,
): Cell[][] {
  const b = blocks(t, s, compact);
  const rows: Cell[][] = [];
  const breakdown: Cell = s.expenseCount > 0
    ? { title: "Where it went", flex: 1.15, block: b.categoryBars }
    : { title: "Who paid up front", flex: 1.15, block: b.peopleBars(s.payers) };

  if (b.isYear) {
    rows.push([
      { title: "Total spent", flex: 1, block: b.hero },
      { title: "Spending by month", flex: 1.5, block: b.monthBars },
    ]);
    rows.push([{ block: b.highlights }]);
    rows.push([
      breakdown,
      { title: "Who spent what", flex: 1, block: b.peopleBars(s.spenders) },
    ]);
    rows.push([
      {
        title: "Balances at year end",
        flex: 1.15,
        block: b.diverging(s.balances),
      },
      { title: "Top restaurants", flex: 1, block: b.restaurants },
    ]);
    if (s.trips.length > 0) rows.push([{ title: "Trips", block: b.trips }]);
  } else if (b.oneBill) {
    rows.push([
      { title: "Total spent", flex: 1.2, block: b.hero },
      { title: "Purchase", tile: true, block: b.purchase },
      { title: "Spent by", tile: true, block: b.beneficiary },
    ]);
    rows.push([
      { title: "Balances at month end", flex: 1.15, block: b.diverging(s.balances) },
      { title: "Year to date", block: b.quietDetails },
    ]);
    if (s.trips.length > 0) rows.push([{ title: "Trips closed", block: b.trips }]);
  } else {
    rows.push([
      { title: "Total spent", flex: 1.2, block: b.hero },
      { title: "Biggest expense", tile: true, block: b.biggestTile },
      { title: "Biggest spender", tile: true, block: b.spenderTile },
    ]);
    rows.push([
      b.singleCategory ? { title: "Year to date", flex: 1.15, block: b.yearToDate } : breakdown,
      { title: "Balance changes", flex: 1, block: b.diverging(s.changes) },
    ]);
    rows.push([
      {
        title: "Balances at month end",
        flex: 1.15,
        block: b.diverging(s.balances),
      },
      { title: "Who spent what", flex: 1, block: b.peopleBars(s.spenders) },
    ]);
    if (s.trips.length > 0)
      rows.push([{ title: "Trips closed", block: b.trips }]);
  }
  if (withChart) {
    rows.push([
      {
        title: b.isYear ? "Balance history" : "Balance history, last 6 months",
        block: b.chart,
      },
    ]);
  }
  return rows;
}

/** One narrow column: big blocks get a row each, stat tiles stay two to a row. */
function toStory(rows: Cell[][]): Cell[][] {
  const out: Cell[][] = [];
  for (const row of rows) {
    const tiles = row.filter((c) => c.tile);
    for (const c of row.filter((c) => !c.tile)) out.push([{ ...c, flex: 1 }]);
    for (let i = 0; i < tiles.length; i += 2) out.push(tiles.slice(i, i + 2));
  }
  return out;
}

/** A full-width strip of the card (the header, or one row of blocks), drawn with its top at y = 0. */
interface Strip {
  h: number;
  /** Draw it `h` tall (cards stretch to fill; content stays at the top). */
  draw: (h: number) => string;
}

/**
 * Cut `heights` into `count` consecutive groups so the tallest group is as
 * short as possible, and the rest as equal as possible. Returns the index each
 * group starts at.
 */
function splitEvenly(heights: number[], count: number): number[] {
  const n = heights.length;
  const groups = Math.max(1, Math.min(count, n));
  let best: number[] = [0];
  let bestTallest = Infinity;
  let bestSpread = Infinity;
  const tryCuts = (starts: number[]) => {
    if (starts.length === groups) {
      const sums = starts.map((s, i) =>
        heights.slice(s, starts[i + 1] ?? n).reduce((a, b) => a + b, 0),
      );
      const tallest = Math.max(...sums);
      const spread = sums.reduce((a, b) => a + b * b, 0);
      if (
        tallest < bestTallest ||
        (tallest === bestTallest && spread < bestSpread)
      ) {
        bestTallest = tallest;
        bestSpread = spread;
        best = starts;
      }
      return;
    }
    for (
      let next = starts[starts.length - 1] + 1;
      next <= n - (groups - starts.length);
      next++
    ) {
      tryCuts([...starts, next]);
    }
  };
  tryCuts([0]);
  return best;
}

/** What the total covers and what was left out of it, wrapped to `width`. */
function footnotes(s: ReviewStats, size: number, width: number): string[] {
  const excluded = NOT_SPENDING.map(name => {
    const row = s.notCounted.find(c => c.name === name);
    return row ? `${name.toLowerCase()} (${money(row.amountCents)})` : name.toLowerCase();
  });
  const labels = [`Excludes trips, ${excluded.join(" and ")}`];
  if (s.estimatedSplits) labels.push(`${s.estimatedSplits} estimated ${s.estimatedSplits === 1 ? "split" : "splits"}`);
  if (s.uncategorisedCount) labels.push(`${s.uncategorisedCount} uncategorised`);
  const lines: string[] = [];
  for (const label of labels) {
    const last = lines.length - 1;
    const joined = `${lines[last]}  ·  ${label}`;
    if (last >= 0 && textWidth(joined, size) <= width) lines[last] = joined;
    else lines.push(label);
  }
  return lines;
}

/**
 * The card as one or more SVGs of identical width. With `parts` above 1 the
 * rows are shared out between that many images, meant to be posted one after
 * another so they read as a single continuous card.
 */
export function renderReviewSvgs(
  stats: ReviewStats,
  options: ReviewImageOptions = {},
): string[] {
  const t: ReviewTheme = REVIEW_THEMES[options.theme ?? "slate"];
  const pages = options.layout === "pages";
  const story = options.layout === "story" || pages;
  const W = pages ? 640 : story ? 760 : 1100;
  const M = pages ? 20 : story ? 28 : 36;
  const GAP = 16;
  const PAD = t.card ? 22 : 4;
  const TITLE_H = 30;
  const inner = W - M * 2;

  // ---- header ----
  const p = stats.period;
  const inProgress = stats.inProgress;
  const startIso = p.start.toISOString().split("T")[0];
  const endIso = inProgress
    ? stats.lastEntryDate
    : p.end.toISOString().split("T")[0];
  const range = `${inProgress ? "So far: " : ""}${shortDate(startIso)} - ${shortDate(endIso, true)}`;
  const title = `${p.label} in review`;
  const head: string[] = [];
  let headH: number;
  if (t.header === "band") {
    const stops = (t.band ?? [t.accent])
      .map(
        (c, i, a) =>
          `<stop offset="${a.length === 1 ? 0 : i / (a.length - 1)}" stop-color="${c}"/>`,
      )
      .join("");
    head.push(
      `<defs><linearGradient id="band" x1="0" y1="0" x2="1" y2="1">${stops}</linearGradient></defs>`,
      rect(M, 0, inner, 132, "url(#band)", 18),
      textPath("BIG BRAIN BLOCKCHAIN", M + 28, 40, 13, "#FFFFFF", "start", {
        bold: true,
        opacity: 0.8,
      }),
      textPath(title, M + 28, 86, 40, "#FFFFFF", "start", { bold: true }),
      textPath(range, M + 28, 112, 15, "#FFFFFF", "start", { opacity: 0.85 }),
    );
    headH = 132;
  } else {
    head.push(
      textPath("BIG BRAIN BLOCKCHAIN", M, 14, 13, t.accent, "start", {
        bold: true,
      }),
      textPath(title, M, 60, 40, t.text, "start", { bold: true }),
      textPath(
        range,
        story ? M : W - M,
        story ? 86 : 60,
        15,
        t.muted,
        story ? "start" : "end",
      ),
    );
    headH = story ? 96 : 72;
    if (t.header === "rule") {
      head.push(rect(M, headH, 72, 4, t.accent, 2));
      headH += 4;
    }
    headH += 4;
  }

  // ---- rows of cards ----
  const rows = rowsFor(t, stats, options.chart ?? false, pages);
  const strips: Strip[] = (story ? toStory(rows) : rows).map((row) => {
    const totalFlex = row.reduce((a, c) => a + (c.flex ?? 1), 0);
    const usable = inner - GAP * (row.length - 1);
    let x = M;
    const drawn = row.map((cell) => {
      const w = (usable * (cell.flex ?? 1)) / totalFlex;
      const body = cell.block(
        x + PAD,
        PAD + (cell.title ? TITLE_H : 0),
        w - PAD * 2,
      );
      const placed = { cell, x, w, ...body };
      x += w + GAP;
      return placed;
    });
    const h =
      Math.max(...drawn.map((d) => d.h + (d.cell.title ? TITLE_H : 0))) +
      PAD * 2;
    const draw = (cardH: number) => {
      const parts: string[] = [];
      for (const d of drawn) {
        const titleH = d.cell.title ? TITLE_H : 0;
        // Draw again with the real card height so lists can spread out to fill it
        const svg =
          cardH > h
            ? d.cell.block(
                d.x + PAD,
                PAD + titleH,
                d.w - PAD * 2,
                cardH - PAD * 2 - titleH,
              ).svg
            : d.svg;
        if (t.card) {
          const stroke = t.cardStroke
            ? ` stroke="${t.cardStroke}" stroke-width="1"`
            : "";
          parts.push(rect(d.x, 0, d.w, cardH, t.card, 14, stroke));
        } else {
          parts.push(rect(d.x, 0, d.w, 1.5, t.line));
        }
        if (d.cell.title) {
          parts.push(
            textPath(
              d.cell.title.toUpperCase(),
              d.x + PAD,
              PAD + 12,
              12,
              t.muted,
              "start",
              { bold: true },
            ),
          );
        }
        parts.push(svg);
      }
      return parts.join("");
    };
    return { h, draw };
  });

  const headStrip: Strip = { h: headH, draw: () => head.join("") };
  const footSize = pages ? 11 : 12;
  const footLines = footnotes(stats, footSize, inner);
  const FOOT_LINE = 16;
  /** Extra height the footnote takes when it runs onto more lines. */
  const footExtra = (footLines.length - 1) * FOOT_LINE;
  /** Drawn with its last line at y. */
  const footnote = (y: number) =>
    footLines
      .map((line, i) =>
        textPath(
          line,
          M,
          y - footExtra + i * FOOT_LINE,
          footSize,
          t.muted,
          "start",
          { opacity: 0.8 },
        ),
      )
      .join("");
  const wrap = (H: number, body: string[]) =>
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
      rect(0, 0, W, H, t.bg),
      ...body,
      "</svg>",
    ].join("");
  const all: Strip[] = [headStrip, ...strips];

  // ---- pages: every image exactly the same size ----
  if (pages) {
    // Discord fits each image into a fixed box, so an image that is tall for
    // its width gets shrunk, and two images of different shapes come out at
    // different widths. Same-size landscape pages all display at one width.
    const EDGE = GAP / 2;
    const heightOf = (g: Strip[]) =>
      g.reduce((a, x) => a + x.h, 0) + GAP * (g.length - 1);
    // The header always shares its page with the first card
    const blocks = [all.slice(0, 2), ...all.slice(2).map((x) => [x])];
    // Every page ends up as tall as the tallest card anyway
    const LIMIT = Math.max(412 - EDGE * 2, ...blocks.map(heightOf));
    let pageCount = 0;
    let used = Infinity;
    for (const block of blocks) {
      if (used + GAP + heightOf(block) <= LIMIT) {
        used += GAP + heightOf(block);
      } else {
        pageCount++;
        used = heightOf(block);
      }
    }
    // Greedy packing found how few pages are needed; now share the strips out
    // evenly over that many so no page is left half empty.
    const starts = splitEvenly(
      blocks.map((b) => heightOf(b) + GAP),
      pageCount,
    );
    const groups = starts.map((start, i) =>
      blocks.slice(start, starts[i + 1] ?? blocks.length).flat(),
    );
    const FOOT = 18 + footExtra;
    const contentH = Math.max(
      ...groups.map(
        (g, i) => heightOf(g) + (i === groups.length - 1 ? FOOT : 0),
      ),
    );
    const H = contentH + EDGE * 2;
    return groups.map((group, i) => {
      const last = i === groups.length - 1;
      // Spare room goes to the cards (never the header) so every page is filled edge to edge
      const stretchy = group.filter((x) => x !== headStrip);
      const spare = contentH - heightOf(group) - (last ? FOOT : 0);
      let y = EDGE;
      const body: string[] = [];
      for (const strip of group) {
        const h =
          strip.h + (stretchy.includes(strip) ? spare / stretchy.length : 0);
        body.push(
          `<g transform="translate(0 ${y.toFixed(1)})">${strip.draw(h)}</g>`,
        );
        y += h + GAP;
      }
      if (last) body.push(footnote(H - EDGE - 4));
      return wrap(H, body);
    });
  }

  // ---- otherwise: share the strips out between `parts` images ----
  const starts = splitEvenly(
    all.map((x) => x.h + GAP),
    options.parts ?? 1,
  );
  return starts.map((start, i) => {
    const last = i === starts.length - 1;
    const group = all.slice(start, starts[i + 1] ?? all.length);
    let y = i === 0 ? M : GAP;
    const body: string[] = [];
    for (const strip of group) {
      body.push(`<g transform="translate(0 ${y})">${strip.draw(strip.h)}</g>`);
      y += strip.h + GAP;
    }
    let H = y - GAP + (last ? 0 : GAP);
    if (last) {
      body.push(footnote(y + 10 + footExtra));
      H = y + 10 + footExtra + M - 8;
    }
    return wrap(H, body);
  });
}

/** Rendered at 2x so the card stays sharp when Discord scales it. */
export function renderReviewPngs(
  stats: ReviewStats,
  options: ReviewImageOptions = {},
): Buffer[] {
  return renderReviewSvgs(stats, options).map((svg) =>
    Buffer.from(
      new Resvg(svg, { fitTo: { mode: "zoom", value: 2 } }).render().asPng(),
    ),
  );
}
