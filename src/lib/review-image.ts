import { Resvg } from "@resvg/resvg-js";
import { getUserById } from "@/lib/users";
import { symlogAxis, symlogT } from "@/lib/chart-scale";
import { fitText, textPath, textWidth, type Anchor } from "@/lib/svg-text";
import type { ReviewStats } from "@/lib/review";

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
  /** Category bar colours, in order. */
  palette: string[];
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
    palette: [
      "#3B82F6",
      "#10B981",
      "#F59E0B",
      "#8B5CF6",
      "#EC4899",
      "#06B6D4",
      "#F97316",
      "#94A3B8",
    ],
    header: "plain",
  },
  /** Blue gradient banner, outlined cards, bars in blues and cyans only. */
  blue: {
    ...SITE,
    bg: "#0F172A",
    card: "#172033",
    cardStroke: "#334155",
    line: "#334155",
    accent: "#60A5FA",
    palette: [
      "#3B82F6",
      "#22D3EE",
      "#818CF8",
      "#38BDF8",
      "#A78BFA",
      "#93C5FD",
      "#67E8F9",
      "#64748B",
    ],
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
    palette: [
      "#F59E0B",
      "#FB7185",
      "#34D399",
      "#60A5FA",
      "#C084FC",
      "#FDBA74",
      "#2DD4BF",
      "#94A3B8",
    ],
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
    palette: [
      "#A78BFA",
      "#F472B6",
      "#38BDF8",
      "#34D399",
      "#FBBF24",
      "#FB923C",
      "#818CF8",
      "#94A3B8",
    ],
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

/** People pick their own colours, and some (black, dark green) vanish on a dark card. */
function userColor(id: number): string {
  const hex = getUserById(id)?.color ?? "#94A3B8";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (luminance >= 0.38) return hex;
  const lift = luminance < 0.05 ? 0.8 : 0.35;
  const mix = (v: number) =>
    Math.round(v + (255 - v) * lift)
      .toString(16)
      .padStart(2, "0");
  return `#${mix(r)}${mix(g)}${mix(b)}`;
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
    if (s.settlementCount > 0)
      counts.push(plural(s.settlementCount, "settlement"));
    out.push(text(counts.join("  ·  "), x, y + 82, 16, t.muted));
    let h = 90;
    if (s.settlementCount > 0) {
      out.push(
        text(`${money(s.settledCents)} settled up`, x, y + h + 16, 15, t.muted),
      );
      h += 24;
    }
    for (const trip of s.trips) {
      const totals = trip.totals
        .map((x) => tripTotal(x.currency, x.amount))
        .join(" + ");
      out.push(
        text(
          fitText(`+ ${totals} on ${trip.name}`, 15, w),
          x,
          y + h + 16,
          15,
          t.accent,
        ),
      );
      h += 24;
    }
    return { svg: out.join(""), h };
  };

  const monthBars: Block = (x, y, w, fill) => {
    const out: string[] = [];
    const max = Math.max(1, ...s.months.map((m) => m.spentCents));
    const busiest = s.months.reduce(
      (a, b) => (b.spentCents > a.spentCents ? b : a),
      s.months[0],
    );
    const STATS_H = 62;
    const plotH =
      96 + Math.min(90, Math.max(0, (fill ?? 0) - (34 + 96 + 24 + STATS_H)));
    const top = y + 34;
    const gap = 8;
    const bw = (w - gap * 11) / 12;
    const fullName = new Date(`${busiest.key}-01T00:00:00Z`).toLocaleDateString(
      "en-US",
      {
        month: "long",
        timeZone: "UTC",
      },
    );
    out.push(
      text(`Busiest: ${fullName}`, x, y + 14, 16, t.text, "start", true),
      text(
        `${money(busiest.spentCents)} over ${plural(busiest.count, "expense")}`,
        x + w,
        y + 14,
        15,
        t.muted,
        "end",
      ),
    );
    s.months.forEach((m, i) => {
      const bx = x + i * (bw + gap);
      const bh =
        m.spentCents > 0 ? Math.max(3, (m.spentCents / max) * plotH) : 0;
      out.push(rect(bx, top, bw, plotH, t.line, 5, ' opacity="0.35"'));
      if (bh > 0) {
        out.push(
          rect(
            bx,
            top + plotH - bh,
            bw,
            bh,
            t.accent,
            5,
            m === busiest ? "" : ' opacity="0.45"',
          ),
        );
      }
      out.push(
        text(
          m.label,
          bx + bw / 2,
          top + plotH + 18,
          12,
          m === busiest ? t.text : t.muted,
          "middle",
        ),
      );
    });
    // Three small figures under the bars
    const active = s.months.filter((m) => m.count > 0);
    const quietest = active.reduce(
      (a, b) => (b.spentCents < a.spentCents ? b : a),
      active[0],
    );
    const figures: [string, string][] = [
      [
        "Average month",
        money(Math.round(s.spentCents / Math.max(1, active.length))),
      ],
      [
        "Average expense",
        money(
          Math.round(
            s.spentCents /
              Math.max(
                1,
                active.reduce((a, m) => a + m.count, 0),
              ),
          ),
        ),
      ],
      [
        "Quietest month",
        quietest ? `${quietest.label}, ${money(quietest.spentCents)}` : "-",
      ],
    ];
    const fy = top + plotH + 24 + 14;
    out.push(rect(x, fy, w, 1, t.line));
    figures.forEach(([label, value], i) => {
      const fx = x + (w / 3) * i;
      out.push(
        text(label.toUpperCase(), fx, fy + 22, 11, t.muted, "start", true),
        text(
          fitText(value, 17, w / 3 - 12),
          fx,
          fy + 46,
          17,
          t.text,
          "start",
          true,
        ),
      );
    });
    return { svg: out.join(""), h: 34 + plotH + 24 + STATS_H };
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
    const MAX_ROWS = compact ? 6 : 8;
    let rows = s.categories.filter((c) => c.amountCents > 0);
    if (rows.length > MAX_ROWS) {
      const rest = rows.slice(MAX_ROWS - 1);
      rows = [
        ...rows.slice(0, MAX_ROWS - 1),
        {
          name: "Everything else",
          amountCents: rest.reduce((a, c) => a + c.amountCents, 0),
          count: rest.reduce((a, c) => a + c.count, 0),
        },
      ];
    }
    if (rows.length === 0)
      return {
        svg: text("Nothing to break down.", x, y + 16, 15, t.muted),
        h: 24,
      };
    const total = rows.reduce((a, c) => a + c.amountCents, 0) || 1;
    const max = rows[0].amountCents || 1;
    const out: string[] = [];
    rows.forEach((c, i) => {
      const ry = y + i * pitchFor(44, rows.length, fill);
      const pct = `${Math.round((c.amountCents / total) * 100)}%`;
      out.push(
        text(fitText(c.name, 15, w - 190), x, ry + 15, 15, t.text),
        text(pct, x + w, ry + 15, 14, t.muted, "end"),
        text(
          money(c.amountCents),
          x + w - 52,
          ry + 15,
          15,
          t.text,
          "end",
          true,
        ),
        rect(x, ry + 24, w, 8, t.line, 4, ' opacity="0.5"'),
        rect(
          x,
          ry + 24,
          Math.max(6, (c.amountCents / max) * w),
          8,
          t.palette[i % t.palette.length],
          4,
        ),
      );
    });
    return {
      svg: out.join(""),
      h: rows.length * pitchFor(44, rows.length, fill) - 8,
    };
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
      const max = rows[0].amountCents || 1;
      const amountCol = 104;
      const barW = w - NAME_COL - amountCol;
      const out: string[] = [];
      rows.forEach((r, i) => {
        const ry = y + i * pitch;
        out.push(
          `<circle cx="${x + 6}" cy="${ry + 11}" r="5" fill="${userColor(r.userId)}"/>`,
          text(userName(r.userId), x + 18, ry + 16, 15, t.text),
          rect(x + NAME_COL, ry + 5, barW, 12, t.line, 6, ' opacity="0.5"'),
          rect(
            x + NAME_COL,
            ry + 5,
            Math.max(6, (r.amountCents / max) * barW),
            12,
            userColor(r.userId),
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
          `<circle cx="${x + 6}" cy="${ry + 11}" r="5" fill="${userColor(r.userId)}"/>`,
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

  const places: Block = (x, y, w, fill) => {
    const rows = s.places.slice(0, 5);
    if (rows.length === 0)
      return {
        svg: text("No place visited twice.", x, y + 16, 15, t.muted),
        h: 24,
      };
    const out: string[] = [];
    rows.forEach((p, i) => {
      const ry = y + i * pitchFor(32, rows.length, fill);
      const right = `${p.count} visits  ·  ${money(p.amountCents)}`;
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
          text(fitText(`Mostly: ${cats}`, 14, w), x, ry + 66, 14, t.muted),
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
        `<circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${userColor(id)}"/>`,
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

    for (const v of ticks) {
      out.push(
        `<line x1="${x + padL}" y1="${py(v)}" x2="${x + padL + plotW}" y2="${py(v)}" stroke="${t.line}" stroke-width="${v === 0 ? 1.5 : 1}" stroke-dasharray="${v === 0 ? "6 3" : "3 3"}"/>`,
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
        `<path d="${d}" fill="none" stroke="${userColor(id)}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`,
        `<circle cx="${px(ts[ts.length - 1]).toFixed(1)}" cy="${py(values[values.length - 1]).toFixed(1)}" r="4" fill="${userColor(id)}"/>`,
      );
    }
    return { svg: out.join(""), h: top + plotH + 26 - y };
  };

  const biggestTile = s.biggest
    ? tile(money(s.biggest.amountCents), [
        s.biggest.item,
        `${shortDate(s.biggest.date)}, paid by ${s.biggest.payerIds.map(userName).join(" & ")}`,
      ])
    : tile("-", ["No expenses"]);
  const personTile = (
    row: { userId: number; amountCents: number } | undefined,
    note: string,
  ) =>
    row
      ? tile(
          userName(row.userId),
          [money(row.amountCents), note],
          userColor(row.userId),
        )
      : tile("-", [note]);
  const swing = s.swings[0];
  const swingTile = swing
    ? tile(
        userName(swing.userId),
        [
          `${signed(swing.lowCents)} to ${signed(swing.highCents)}`,
          "lowest to highest balance",
        ],
        userColor(swing.userId),
      )
    : tile("-", ["No balance moved"]);

  return {
    isYear,
    hero,
    monthBars,
    categoryBars,
    peopleBars,
    diverging,
    places,
    trips,
    chart,
    biggestTile,
    spenderTile: personTile(s.spenders[0], "their share of everything"),
    payerTile: personTile(s.payers[0], "paid up front"),
    swingTile,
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
  const breakdown: Cell = s.categorised
    ? { title: "Where it went", flex: 1.15, block: b.categoryBars }
    : { title: "Who paid up front", flex: 1.15, block: b.peopleBars(s.payers) };

  if (b.isYear) {
    rows.push([
      { title: "Total spent", flex: 1, block: b.hero },
      { title: "Spending by month", flex: 1.5, block: b.monthBars },
    ]);
    rows.push([
      { title: "Biggest expense", tile: true, block: b.biggestTile },
      { title: "Biggest spender", tile: true, block: b.spenderTile },
      { title: "Fronted the most", tile: true, block: b.payerTile },
      { title: "Biggest balance swing", tile: true, block: b.swingTile },
    ]);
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
      { title: "Most-visited places", flex: 1, block: b.places },
    ]);
    if (s.trips.length > 0) rows.push([{ title: "Trips", block: b.trips }]);
  } else {
    rows.push([
      { title: "Total spent", flex: 1.2, block: b.hero },
      { title: "Biggest expense", tile: true, block: b.biggestTile },
      { title: "Biggest spender", tile: true, block: b.spenderTile },
    ]);
    rows.push([
      breakdown,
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
 * short as possible. Returns the index each group starts at.
 */
function splitEvenly(heights: number[], count: number): number[] {
  const n = heights.length;
  const groups = Math.max(1, Math.min(count, n));
  let best: number[] = [0];
  let bestTallest = Infinity;
  const tryCuts = (starts: number[]) => {
    if (starts.length === groups) {
      const tallest = Math.max(
        ...starts.map((s, i) =>
          heights.slice(s, starts[i + 1] ?? n).reduce((a, b) => a + b, 0),
        ),
      );
      if (tallest < bestTallest) {
        bestTallest = tallest;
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
  const inProgress = p.end.getTime() > Date.now();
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
  const footnote = (y: number) =>
    textPath(
      "Main ledger only. Currency exchange, rebates and trip spending are not in the total.",
      M,
      y,
      pages ? 11 : 12,
      t.muted,
      "start",
      { opacity: 0.8 },
    );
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
    const LIMIT = 400 - EDGE * 2;
    const groups: Strip[][] = [];
    let used = 0;
    for (const strip of all) {
      const current = groups[groups.length - 1];
      if (current && used + GAP + strip.h <= LIMIT) {
        current.push(strip);
        used += GAP + strip.h;
      } else {
        groups.push([strip]);
        used = strip.h;
      }
    }
    // Greedy packing found how few pages are needed; now share the strips out
    // evenly over that many so no page is left half empty.
    const starts = splitEvenly(
      all.map((x) => x.h + GAP),
      groups.length,
    );
    const even = starts.map((start, i) =>
      all.slice(start, starts[i + 1] ?? all.length),
    );
    groups.splice(0, groups.length, ...even);
    const heightOf = (g: Strip[]) =>
      g.reduce((a, x) => a + x.h, 0) + GAP * (g.length - 1);
    const FOOT = 18;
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
      body.push(footnote(y + 10));
      H = y + 10 + M - 8;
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
