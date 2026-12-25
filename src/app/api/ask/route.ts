import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { askLedger } from "@/lib/ask/ask";
import { loadAskEntries } from "@/lib/ask/load";
import { getUserById } from "@/lib/users";
import { todayString } from "@/lib/utils";

/**
 * POST /api/ask: a question about the ledger in plain English, answered from
 * read-only lookups (see src/lib/ask). Body: { question, userId? }.
 */
export const maxDuration = 60;

const MAX_QUESTION = 300;

export interface AskResponse {
  answer: string;
  sources: { id: number; item: string; date: string; href: string }[];
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Anthropic API key not configured" }, { status: 500 });

  const body = await request.json().catch(() => null);
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question || question.length > MAX_QUESTION) {
    return NextResponse.json({ error: `Ask something in up to ${MAX_QUESTION} characters` }, { status: 400 });
  }

  try {
    const { entries, transfers } = await loadAskEntries();
    const { answer, entryIds } = await askLedger(new Anthropic({ apiKey }), question, {
      entries,
      transfers,
      today: todayString(),
      asker: getUserById(Number(body.userId))?.name ?? null,
    });
    const response: AskResponse = {
      answer,
      sources: entryIds.map((id) => {
        const e = entries.find((x) => x.id === id)!;
        return {
          id,
          item: e.item,
          date: e.date,
          href: e.ledger === "main" ? `/transactions?id=${id}` : `/trips/${e.ledger}`,
        };
      }),
    };
    return NextResponse.json(response);
  } catch (error) {
    console.error("Ask failed:", error);
    return NextResponse.json({ error: "Couldn't answer that one. Try again, or word it differently." }, { status: 502 });
  }
}
