import { after } from "next/server";
import { suggestedUser, snowflake, validSignature, type Member } from "@/lib/discord-entry/auth";
import { begin, change, editable, finished } from "@/lib/discord-entry/drafts";
import { blank, fromForm, fromText, modal, type Field } from "@/lib/discord-entry/form";
import { todayString } from "@/lib/utils";
import { validLedgerDate } from "@/lib/transaction-filters";
import { parseEntryText } from "@/lib/voice/parse";

export const maxDuration = 90;

type Interaction = {
  id: string;
  type: number;
  application_id: string;
  guild_id?: string;
  member?: Member;
  token: string;
  data?: {
    name?: string;
    options?: { name: string; value: string }[];
    custom_id?: string;
    components?: Field[];
    values?: string[];
  };
};

const stale = "This preview expired or changed. Check the latest message or the ledger before starting again.";
const ephemeral = (content: string) => Response.json({ type: 4, data: { flags: 64, content } });

type Reply = { content: string; components: unknown[] };

// Interaction tokens can update a private response without a bot token.
// Never log the callback URL or an upstream exception containing it.
async function respond(i: Interaction, message: Reply | null) {
  const url = "https://discord.com/api/v10/webhooks/" + i.application_id + "/" + encodeURIComponent(i.token);
  const payload = message ?? { content: stale, flags: 64 };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url + (message ? "/messages/@original" : ""), {
      method: message ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
    if (response?.ok) return;
    if (!message || (response && response.status < 500 && response.status !== 429)) break;
    const wait = Number(response?.headers.get("retry-after")) || 1;
    if (!attempt) await new Promise(resolve => setTimeout(resolve, Math.min(wait, 5) * 1000));
  }
  console.error("Discord could not update a private expense response");
}

export async function POST(request: Request) {
  const { DISCORD_APPLICATION_ID: app, DISCORD_PUBLIC_KEY: key, DISCORD_GUILD_ID: guild } = process.env;
  if (!app || !key || !guild) return new Response("Discord setup incomplete", { status: 503 });
  const raw = Buffer.from(await request.arrayBuffer());
  if (!validSignature(request.headers, raw, key)) return new Response("Invalid signature", { status: 401 });
  let i: Interaction;
  try {
    i = JSON.parse(raw.toString("utf8"));
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  if (i?.type === 1) return Response.json({ type: 1 }); // Signed endpoint verification
  if (i?.application_id !== app) return new Response("Invalid application", { status: 401 });
  const owner = i.member?.user?.id;
  if (!owner || i.guild_id !== guild) return ephemeral("This command is only available in the ledger server.");
  const data = i.data;
  if (!data || !snowflake.test(i.id) || !i.token) return ephemeral("Invalid expense request.");

  // Acknowledge before AI or database work. The initial slash command can
  // open a modal directly. Only reopening a prefilled edit needs a lookup.
  if (i.type === 2 && data.name === "expense") {
    const creator = suggestedUser(i.member!);
    const date = todayString();
    const text = data.options?.find(o => o.name === "text")?.value.trim();
    if (!text) return Response.json(modal(i.id + ":0:" + date, blank(date, creator)));
    if (text.length > 500) return ephemeral("Use up to 500 characters.");
    after(async () => {
      try {
        const parsed = await parseEntryText(text, date, true).catch(() => null);
        const draft = parsed && fromText(parsed, creator);
        if (!draft) {
          await respond(i, finished(parsed
            ? "Use the web app for complex entries. Discord supports one CAD expense with one payer and equal shares."
            : "Couldn’t read that text. Run /expense without text to open the form."));
          return;
        }
        await respond(i, await begin(i.id, owner, draft));
      } catch {
        await respond(i, finished("Couldn’t prepare this expense. Nothing was saved."));
      }
    });
    return Response.json({ type: 5, data: { flags: 64 } });
  }

  const match = /^(form|edit|save|override|cancel|speaker):(\d{17,20}):(\d{1,8})(?::([\d-]+))?$/.exec(data.custom_id ?? "");
  if (!match) return ephemeral("Unknown expense action.");
  const [, action, id, revision, date] = match;
  const draftKey = { id, version: Number(revision) };
  const initial = draftKey.version === 0;
  if (initial && !validLedgerDate(date)) return ephemeral("Invalid expense date.");
  if (action === "form" ? i.type !== 5 || !Array.isArray(data.components) : i.type !== 3 || initial) {
    return ephemeral("Invalid expense action.");
  }
  if (action === "edit") {
    // Discord cannot open a modal after a deferred response.
    const deadline = AbortSignal.timeout(1800);
    try {
      const current = await Promise.race([
        editable(draftKey, owner),
        new Promise<never>((_, reject) => deadline.addEventListener("abort", () => reject(new Error("timeout")))),
      ]);
      return current ? Response.json(modal(id + ":" + revision, current)) : ephemeral(stale);
    } catch {
      return ephemeral("Couldn’t open this expense. Try Edit again.");
    }
  }

  after(async () => {
    try {
      if (initial) {
        await respond(i, await begin(id, owner, fromForm(date, data.components!, suggestedUser(i.member!))));
        return;
      }
      const result = await change(draftKey, owner, action, data.components, Number(data.values?.[0]));
      await Promise.all([
        respond(i, result?.message ?? null),
        result && "notify" in result && result.notify().catch(() => console.error("Expense notification failed")),
      ]);
    } catch {
      console.error("Discord expense action failed");
      await respond(i, finished("Couldn’t confirm the result. Check the ledger before retrying."));
    }
  });
  return Response.json(initial ? { type: 5, data: { flags: 64 } } : { type: 6 });
}
