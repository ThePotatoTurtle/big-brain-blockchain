import Anthropic from "@anthropic-ai/sdk";
import { buildVoiceSystemPrompt, VOICE_ENTRY_JSON_SCHEMA } from "./prompt";
import type { VoiceParsedEntry } from "./schema";

const discordRules = `
## Discord text entry
The author is known. When the payer is omitted leave payers empty. The app defaults to the author, so never warn about an omitted payer.
With no named payer, "split with X and Y" includes the author (-1), X and Y. "Split between X and Y" includes only X and Y.
Set requiresWeb to true for an explicitly non-CAD currency, trip ledger, unequal or weighted shares, multiple expenses, multiple payers, refunds or settlements. Do not convert money. A missing item, total or participant list alone is fine, since the author can fill them in.`;

const discordSchema = {
  ...VOICE_ENTRY_JSON_SCHEMA,
  required: [...VOICE_ENTRY_JSON_SCHEMA.required, "requiresWeb"],
  properties: { ...VOICE_ENTRY_JSON_SCHEMA.properties, requiresWeb: { type: "boolean" } },
};

export async function parseEntryText(transcript: string, today: string, discord = false):
  Promise<(VoiceParsedEntry & { requiresWeb?: boolean }) | null> {
  const client = new Anthropic(discord ? { timeout: 25_000, maxRetries: 0 } : {});
  const message = await client.messages.create({
    model: "claude-sonnet-5-6",
    max_tokens: 4096,
    // The system prompt is long and byte-identical across calls except for
    // the date, so it caches cleanly and costs ~nothing after the first call.
    system: [
      {
        type: "text",
        text: buildVoiceSystemPrompt(today) + (discord ? discordRules : ""),
        cache_control: { type: "ephemeral" },
      },
    ],
    // Adaptive thinking at low effort: this is bounded extraction and the
    // user is waiting on it.
    thinking: { type: "adaptive" },
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: discord ? discordSchema : VOICE_ENTRY_JSON_SCHEMA },
    },
    messages: [
      {
        role: "user",
        content: `Parse this dictated entry:\n\n"""${transcript}"""`,
      },
    ],
  });

  const block = message.content.find((b) => b.type === "text");
  if (message.stop_reason !== "end_turn" || block?.type !== "text") return null;
  return JSON.parse(block.text);
}
