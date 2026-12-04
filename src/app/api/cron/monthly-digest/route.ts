import { NextRequest, NextResponse } from "next/server";
import { monthPeriod, previousMonth } from "@/lib/review";
import { runReviewCron } from "@/lib/review-cron";

// The image render can be slow on a cold start
export const maxDuration = 60;

/**
 * Month-in-review card for Discord, triggered by the Vercel cron in vercel.json.
 *
 *   ?month=YYYY-MM  that month instead of the previous one
 *   ?dryRun=1       see runReviewCron for the preview options
 */
export async function GET(request: NextRequest) {
  const month = new URL(request.url).searchParams.get("month") ?? previousMonth();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return NextResponse.json({ error: "month must be YYYY-MM" }, { status: 400 });
  }
  return runReviewCron(request, monthPeriod(month));
}
