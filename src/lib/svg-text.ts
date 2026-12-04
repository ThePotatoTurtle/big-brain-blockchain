import { parse as parseFont } from "opentype.js";
import { NOTO_SANS_TTF } from "@/lib/fonts/noto-sans";

/**
 * Text is converted to vector PATHS rather than emitted as <text>.
 *
 * Renderers resolve <text> through the host's font stack, and serverless hosts
 * ship no fonts — which produced tofu boxes, and then blank labels, in
 * production. resvg-js also has no in-memory font option in v2.6 (only
 * `fontFiles` paths; `fontBuffers` is silently ignored). Baking glyphs into
 * paths removes font resolution from the render step entirely, so labels look
 * identical everywhere regardless of what the host has installed.
 *
 * Shared by the balance chart and the review cards.
 */
const font = parseFont(
  NOTO_SANS_TTF.buffer.slice(
    NOTO_SANS_TTF.byteOffset,
    NOTO_SANS_TTF.byteOffset + NOTO_SANS_TTF.length
  ) as ArrayBuffer
);

export type Anchor = "start" | "middle" | "end";

const round2 = (v: number) => Number(v.toFixed(2));

/**
 * Serialise opentype path commands to SVG path data.
 *
 * Deliberately not using opentype's own toPathData(): it emits no `Z`, so every
 * contour stays open, and resvg then silently drops geometry part-way through a
 * long path (this is what truncated labels mid-word). Closing each contour and
 * separating every token fixes it.
 */
function serializeCommands(
  commands: ReturnType<typeof font.getPath>["commands"]
): string {
  const out: (string | number)[] = [];
  let open = false;
  for (const c of commands) {
    switch (c.type) {
      case "M":
        if (open) out.push("Z");
        out.push("M", round2(c.x), round2(c.y));
        open = true;
        break;
      case "L":
        out.push("L", round2(c.x), round2(c.y));
        break;
      case "Q":
        out.push("Q", round2(c.x1), round2(c.y1), round2(c.x), round2(c.y));
        break;
      case "C":
        out.push(
          "C",
          round2(c.x1), round2(c.y1),
          round2(c.x2), round2(c.y2),
          round2(c.x), round2(c.y)
        );
        break;
      case "Z":
        out.push("Z");
        open = false;
        break;
    }
  }
  if (open) out.push("Z");
  return out.join(" ");
}

export interface TextOptions {
  /** The bundled font has one weight, so bold is faked by stroking the outline. */
  bold?: boolean;
  opacity?: number;
}

/** An SVG <path> of `text` drawn at (x, y), y being the text baseline. */
export function textPath(
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  anchor: Anchor = "start",
  options: TextOptions = {}
): string {
  const width = font.getAdvanceWidth(text, size);
  const tx = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;
  const d = serializeCommands(font.getPath(text, tx, y, size).commands);
  const stroke = options.bold
    ? ` stroke="${fill}" stroke-width="${round2(size * 0.04)}" stroke-linejoin="round"`
    : "";
  const opacity = options.opacity !== undefined ? ` opacity="${options.opacity}"` : "";
  return `<path d="${d}" fill="${fill}"${stroke}${opacity}/>`;
}

/** Rendered width of `text`, for laying things out without overlaps. */
export function textWidth(text: string, size: number): number {
  return font.getAdvanceWidth(text, size);
}

/**
 * Drop characters the bundled font has no glyph for (it is a Latin subset, so
 * emoji and CJK would render as empty boxes), and tidy the whitespace left behind.
 */
export function cleanText(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === " " || font.charToGlyph(ch).index !== 0) out += ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** `text` cut down with a trailing "..." so it is no wider than `maxWidth`. */
export function fitText(text: string, size: number, maxWidth: number): string {
  const cleaned = cleanText(text);
  if (textWidth(cleaned, size) <= maxWidth) return cleaned;
  let cut = cleaned;
  while (cut.length > 1 && textWidth(`${cut.trimEnd()}...`, size) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}...`;
}
