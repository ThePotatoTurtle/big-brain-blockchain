import { NextRequest, NextResponse } from "next/server";
import { buildReview, type ReviewPeriod } from "@/lib/review";
import { renderReviewPngs, type ReviewImageOptions, type ReviewThemeName, REVIEW_THEMES } from "@/lib/review-image";
import { sendReviewCard } from "@/lib/discord";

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
export async function runReviewCron(request: NextRequest, period: ReviewPeriod) {
  const { searchParams } = new URL(request.url);
  const dryRun = searchParams.get("dryRun") === "1";

  const secret = process.env.CRON_SECRET;
  if (!dryRun && secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const stats = await buildReview(period);
    if (dryRun && searchParams.get("image") === "1") {
      if (!stats) return NextResponse.json({ period: period.key, stats: null });
      const theme = searchParams.get("theme") ?? "";
      const look: ReviewImageOptions = {
        theme: theme in REVIEW_THEMES ? (theme as ReviewThemeName) : undefined,
        layout: (["story", "pages"] as const).find((l) => l === searchParams.get("layout")) ?? "dashboard",
        chart: searchParams.get("chart") === "1",
        parts: Number(searchParams.get("parts")) || 1,
      };
      const pngs = renderReviewPngs(stats, look);
      const part = Math.min(pngs.length, Math.max(1, Number(searchParams.get("part")) || 1));
      return new NextResponse(new Uint8Array(pngs[part - 1]), {
        headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
      });
    }
    if (dryRun) return NextResponse.json({ period: period.key, stats });
    if (!stats) return NextResponse.json({ period: period.key, posted: false, reason: "No entries" });

    await sendReviewCard(stats);
    return NextResponse.json({ period: period.key, posted: true });
  } catch (error) {
    console.error("Review card failed:", error);
    return NextResponse.json({ error: "Review card failed" }, { status: 500 });
  }
}
