import { NextRequest, NextResponse } from "next/server";
import { previousMonth, previousYear, yearPeriod } from "@/lib/review";
import { runReviewCron } from "@/lib/review-cron";

// January delivers two sets of cards, each with a bounded retry window.
export const maxDuration = 120;

/**
 * The only scheduled January job. Explicit year/page requests are replays
 * of the annual card alone, so a resume cannot repost December.
 *
 *   ?year=YYYY  that year instead of the previous one
 *   ?dryRun=1   see runReviewCron for the preview options
 */
export async function GET(request: NextRequest) {
  const now = new Date();
  const params = new URL(request.url).searchParams;
  const year = params.get("year") ?? String(previousYear(now));
  if (!/^[1-9]\d{3}$/.test(year)) {
    return NextResponse.json({ error: "year must be YYYY" }, { status: 400 });
  }
  const includeDecember = !params.has("year") && !params.has("startPage") && previousMonth(now) === year + "-12";
  return runReviewCron(request, yearPeriod(Number(year)), includeDecember);
}
