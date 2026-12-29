export interface PageOutcome {
  page: number;
  attempts: number;
  status: "posted" | "failed" | "unknown" | "skipped";
  httpStatus?: number;
}

/** Retry only the current page. Stop at a gap so a resumed delivery stays
 * in order. A lost response may have reached Discord, so check before replay. */
export async function deliverReviewPages(
  count: number,
  startPage: number,
  post: (page: number) => Promise<Response>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
) {
  const pages: PageOutcome[] = Array.from({ length: count }, (_, i) => ({
    page: i + 1, attempts: 0, status: "skipped",
  }));
  if (!Number.isInteger(startPage) || startPage < 1 || startPage > count) {
    return { posted: false, error: "Invalid start page", pages };
  }
  const deadline = Date.now() + 43_000;
  for (const outcome of pages.slice(startPage - 1)) {
    if (outcome.page !== startPage) await sleep(1200);
    for (let attempt = 1; attempt <= 3 && Date.now() < deadline; attempt++) {
      outcome.attempts = attempt;
      let response: Response;
      try {
        response = await post(outcome.page);
      } catch (error) {
        // A DNS or connect failure happens before Discord receives any body.
        // A timeout or reset after sending is ambiguous and must not be replayed.
        const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined;
        const beforeSend = ["EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"].includes(cause?.code ?? "");
        outcome.status = beforeSend ? "failed" : "unknown";
        if (beforeSend && attempt < 3) {
          await sleep(1000 * attempt);
          continue;
        }
        break;
      }
      outcome.httpStatus = response.status;
      if (response.ok) {
        outcome.status = "posted";
        break;
      }
      outcome.status = "failed";
      if (attempt === 3 || (response.status < 500 && response.status !== 429)) break;
      const body = response.status === 429 ? await response.json().catch(() => null) : null;
      const seconds = Number(body?.retry_after ?? response.headers.get("retry-after"));
      const delay = Math.max(1000 * attempt, Number.isFinite(seconds) ? seconds * 1000 : 0);
      if (Date.now() + delay >= deadline) break;
      await sleep(delay);
    }
    if (outcome.status !== "posted") {
      return { posted: false, resumeAt: outcome.page, pages };
    }
  }
  return { posted: true, pages };
}
