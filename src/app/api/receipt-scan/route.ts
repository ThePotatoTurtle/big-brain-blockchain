import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { scanReceipt, ReceiptUnreadableError } from "@/lib/receipt-scan";

/**
 * POST /api/receipt-scan
 *
 * Extracts line items and totals from a receipt photo. Fields the model could
 * not read reliably come back null and listed in `unclearFields`, so the form
 * leaves them blank for the person to fill in. Prompt, schema and model live
 * in lib/receipt-scan.ts.
 */

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  if (!ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "Anthropic API key not configured" },
      { status: 500 }
    );
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");
  if (!file || typeof file === "string" || !file.size) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }

  if (file.size > 25 * 1024 * 1024) {
    return NextResponse.json(
      { error: "File too large (max 25MB)" },
      { status: 400 }
    );
  }

  const mimeType = file.type;
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mimeType)) {
    return NextResponse.json({ error: "Use a JPEG, PNG, WebP or GIF" }, { status: 400 });
  }

  try {
    const data = Buffer.from(await file.arrayBuffer()).toString("base64");
    const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
    const { receipt } = await scanReceipt(client, { type: "base64", mediaType: mimeType, data });
    return NextResponse.json(receipt);
  } catch (err) {
    if (err instanceof ReceiptUnreadableError) {
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    if (err instanceof Anthropic.APIError) {
      console.error("Receipt scan API error:", err.status, err.message);
    } else {
      console.error("Receipt scan error:", err);
    }
    return NextResponse.json({ error: "Receipt scan failed" }, { status: 502 });
  }
}
