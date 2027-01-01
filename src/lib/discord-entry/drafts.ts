import { prisma } from "@/lib/db";
import { insertTransaction, notifyNewExpense } from "@/lib/create-transaction";
import { getUserById } from "@/lib/users";
import { expense, fromForm, identify, needsSpeaker, preview, type Draft, type Field } from "./form";

export type Key = { id: string; version: number };
const expires = () => new Date(Date.now() + 15 * 60_000);

export function finished(content: string) {
  return { content, components: [] };
}

export async function begin(id: string, owner: string, data: Draft) {
  await prisma.discordDraft.deleteMany({ where: { expiresAt: { lte: new Date() } } });
  // Repeated Discord deliveries share one command ID, including modal opens.
  const result = await prisma.discordDraft.createMany({
    data: [{ id, owner, data, expiresAt: expires() }], skipDuplicates: true,
  });
  return result.count ? preview(id + ":1", data) : null;
}

function active(key: Key, owner: string) {
  return { ...key, owner, expiresAt: { gt: new Date() } };
}

export async function editable(key: Key, owner: string) {
  const row = await prisma.discordDraft.findFirst({ where: active(key, owner) });
  return row ? row.data as Draft : null;
}

export async function change(key: Key, owner: string, action: string, fields?: Field[], speaker?: number) {
  const { id, version } = key;
  return prisma.$transaction(async tx => {
    // Claim exactly the version on the button, atomically with the ledger insert.
    // Two taps, an old edit modal, or a retry can never insert a second expense.
    const claimed = await tx.discordDraft.updateMany({
      where: active(key, owner), data: { version: { increment: 1 } },
    });
    if (!claimed.count) return null;
    const row = await tx.discordDraft.findUniqueOrThrow({ where: { id } });
    const draft = row.data as Draft;

    async function revise(data: Draft) {
      await tx.discordDraft.update({ where: { id }, data: { data, expiresAt: expires() } });
      return { message: preview(id + ":" + (version + 1), data) };
    }
    // Erase the contents but reserve the command ID until the replay window closes.
    async function close(content: string) {
      await tx.discordDraft.update({ where: { id }, data: { data: {}, version: 0, expiresAt: expires() } });
      return { message: finished(content) };
    }

    if (action === "cancel") return close("Cancelled. Nothing was added.");
    if (needsSpeaker(draft)) {
      return revise(action === "speaker" && speaker && getUserById(speaker) ? identify(draft, speaker) : draft);
    }
    if (action === "form" && fields) return revise(fromForm(draft.date, fields, draft.creator));
    const body = expense(draft);
    if (typeof body === "string" || action !== (draft.duplicate ? "override" : "save")) {
      return revise(draft);
    }
    const result = await insertTransaction(tx, body, draft.duplicate?.id);
    if (result.possibleDuplicate) return revise({ ...draft, duplicate: result.possibleDuplicate });
    if (!result.saved) return revise({ ...draft, warning: result.error });
    const saved = result.saved;
    return {
      ...await close("✓ Saved expense **#" + saved.id + "** to the main ledger."),
      notify: () => notifyNewExpense(saved, body),
    };
  });
}
