/**
 * Render review cards to PNG files without posting anything to Discord.
 *
 *   npm run review-preview -- 2026-12 2026 --closed    exact Discord styles, end of period
 *   npm run review-preview -- 2026 --all         one year, every theme and layout
 *   npm run review-preview -- 2026-11 --theme=blue --layout=story --chart
 *   --parts=3                split the card into 3 images of the same width
 *   --categories=file.json   {"<transaction id>": "<category>"} to try a labelling
 *                            before it is written to the database
 *
 * Files go to review-previews/ (gitignored: they show real numbers).
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { buildReview, monthPeriod, yearPeriod } from "../src/lib/review";
import { REVIEW_THEMES, renderReviewPngs, type ReviewThemeName } from "../src/lib/review-image";
import { REVIEW_CARD_STYLE } from "../src/lib/discord";

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
  const keys = args.filter((a) => !a.startsWith("--"));
  if (keys.length === 0) throw new Error("Give a month (YYYY-MM) or a year (YYYY)");

  const categoryFile = flag("categories");
  const categoryOverride = categoryFile
    ? new Map(
        Object.entries(JSON.parse(readFileSync(categoryFile, "utf8")) as Record<string, string>).map(
          ([id, category]) => [Number(id), category]
        )
      )
    : undefined;

  const all = args.includes("--all");
  const themes = all
    ? (Object.keys(REVIEW_THEMES) as ReviewThemeName[])
    : [(flag("theme") ?? "blue") as ReviewThemeName];
  const parts = Number(flag("parts")) || 1;

  mkdirSync("review-previews", { recursive: true });
  for (const key of keys) {
    const period = key.includes("-") ? monthPeriod(key) : yearPeriod(Number(key));
    const asOf = args.includes("--closed") ? new Date(period.end.getTime() + 2 * 86400000) : undefined;
    const stats = await buildReview(period, { categoryOverride, asOf });
    const defaults = REVIEW_CARD_STYLE[period.kind];
    const layouts = all ? (["dashboard", "story"] as const)
      : [(flag("layout") ?? (parts > 1 ? "dashboard" : defaults.layout)) as "dashboard" | "story" | "pages"];
    const charts = all ? [false, true] : [!args.includes("--no-chart") && (args.includes("--chart") || !!defaults.chart)];
    if (!stats) {
      console.log(`${key}: no entries, nothing to draw`);
      continue;
    }
    for (const theme of themes) {
      for (const layout of layouts) {
        for (const chart of charts) {
          const pngs = renderReviewPngs(stats, { theme, layout, chart, parts });
          pngs.forEach((png, i) => {
            const part = pngs.length > 1 ? `-${i + 1}of${pngs.length}` : "";
            const file = `review-previews/${key}-${theme}-${layout}${chart ? "-chart" : ""}${part}.png`;
            writeFileSync(file, png);
            console.log(file);
          });
        }
      }
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
