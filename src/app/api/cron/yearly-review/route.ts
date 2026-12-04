import { NextRequest, NextResponse } from "next/server";
import { previousYear, yearPeriod } from "@/lib/review";
import { runReviewCron } from "@/lib/review-cron";

// The image render can be slow on a cold start
export const maxDuration = 60;

/**
 * Year-in-review card for Discord, triggered on January 1 by the Vercel cron.
 *
 *   ?year=YYYY  that year instead of the previous one
 *   ?dryRun=1   see runReviewCron for the preview options
 */
export async function GET(request: NextRequest) {
  const year = new URL(request.url).searchParams.get("year") ?? String(previousYear());
  if (!/^\d{4}$/.test(year)) {
    return NextResponse.json({ error: "year must be YYYY" }, { status: 400 });
  }
  return runReviewCron(request, yearPeriod(Number(year)));
}
