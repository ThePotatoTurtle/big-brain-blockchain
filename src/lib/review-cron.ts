import { NextRequest, NextResponse } from "next/server";
import { buildReviewBatch, type ReviewPeriod } from "@/lib/review";
import { renderReviewPngs, type ReviewImageOptions, type ReviewThemeName, REVIEW_THEMES } from "@/lib/review-image";
import { REVIEW_CARD_STYLE, sendReviewCard } from "@/lib/discord";

/**
 * Shared body of the two review cron routes.
 *
 *   ?dryRun=1          return the numbers as JSON without posting
 *   ?dryRun=1&image=1  return the card itself as a PNG without posting
 *                      (&theme=, &layout=story and &chart=1 try other looks;
 *                      &parts=3&part=2 returns the second of three images)
 *
 * When CRON_SECRET is set, posting requires the bearer token Vercel's cron sends.
 */
export async function runReviewCron(request: NextRequest, period: ReviewPeriod, includeDecember = false) {
  const { searchParams } = new URL(request.url);
  const dryRun = searchParams.get("dryRun") === "1";

  const secret = process.env.CRON_SECRET;
  if (!dryRun && secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { review: stats, december } = await buildReviewBatch(period, includeDecember && !dryRun);
    if (dryRun && searchParams.get("image") === "1") {
      if (!stats) return NextResponse.json({ period: period.key, stats: null });
      const theme = searchParams.get("theme") ?? "";
      const defaults = REVIEW_CARD_STYLE[period.kind];
      const look: ReviewImageOptions = {
        theme: Object.hasOwn(REVIEW_THEMES, theme) ? (theme as ReviewThemeName) : defaults.theme,
        layout: (["dashboard", "story", "pages"] as const).find((l) => l === searchParams.get("layout")) ?? defaults.layout,
        chart: searchParams.has("chart") ? searchParams.get("chart") === "1" : defaults.chart,
        parts: Math.trunc(Number(searchParams.get("parts"))) || 1,
      };
      const pngs = renderReviewPngs(stats, look);
      const part = Math.min(pngs.length, Math.max(1, Math.trunc(Number(searchParams.get("part"))) || 1));
      return new NextResponse(new Uint8Array(pngs[part - 1]), {
        headers: { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Review-Pages": String(pngs.length) },
      });
    }
    if (dryRun) return NextResponse.json({ period: period.key, stats });
    if (!stats) return NextResponse.json({ period: period.key, posted: false, reason: "No entries" });

    // sendReviewCard requests a Discord acknowledgement for every page.
    // If December has no entries there is no monthly message to wait for.
    if (december) {
      const monthly = await sendReviewCard(december);
      if (!monthly.posted) {
        console.error("December delivery incomplete", december.period.key, monthly);
        return NextResponse.json({ period: december.period.key, ...monthly, annual: "blocked" }, { status: 502 });
      }
    }
    const result = await sendReviewCard(stats, Number(searchParams.get("startPage") ?? 1));
    if (!result.posted) console.error("Incomplete review delivery", period.key, result);
    return NextResponse.json({ period: period.key, ...result, decemberPosted: !!december || undefined },
      { status: result.posted ? 200 : 502 });
  } catch (error) {
    console.error("Review card failed:", error);
    return NextResponse.json({ error: "Review card failed" }, { status: 500 });
  }
}
