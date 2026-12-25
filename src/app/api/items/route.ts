import { NextResponse } from "next/server";
import { getItemSuggestions } from "@/lib/item-suggestions";

export const dynamic = "force-dynamic";

/** GET /api/items: past item names for the New Entry form to suggest. */
export async function GET() {
  try {
    return NextResponse.json(await getItemSuggestions());
  } catch (error) {
    console.error("Failed to fetch item suggestions:", error);
    return NextResponse.json({ error: "Failed to fetch items" }, { status: 500 });
  }
}
