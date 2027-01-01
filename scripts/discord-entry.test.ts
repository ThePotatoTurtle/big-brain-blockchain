import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { suggestedUser, validSignature } from "../src/lib/discord-entry/auth";
import { blank, expense, fromForm, fromText, identify, modal, preview } from "../src/lib/discord-entry/form";
import type { VoiceParsedEntry } from "../src/lib/voice/schema";

const date = "2027-01-01";
const id = "123456789012345678";

test("Discord verifies the timestamp and exact bytes before decoding JSON", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url").toString("hex");
  const body = Buffer.from('{ "type": 1 }');
  for (const age of [0, 3600]) {
    const timestamp = String(Math.floor(Date.now() / 1000) - age);
    const signature = sign(null, Buffer.concat([Buffer.from(timestamp), body]), privateKey);
    const headers = new Headers({
      "x-signature-timestamp": timestamp, "x-signature-ed25519": signature.toString("hex"),
    });
    assert.equal(validSignature(headers, body, key), !age);
    assert.equal(validSignature(headers, Buffer.from('{"type":1}'), key), false);
  }
  assert.equal(validSignature(new Headers(), body, key), false);
});

test("Discord names only suggest a payer for an exact match", () => {
  assert.equal(suggestedUser({ nick: " calVIN ", user: { id, global_name: "Andy" } }), 2);
  assert.equal(suggestedUser({ user: { id, global_name: "Henry" } }), 4);
  assert.equal(suggestedUser({ nick: "Andy2", user: { id } }), undefined);
  const payer = modal(id + ":0:" + date, blank(date)).data.components[2].component;
  assert.ok("options" in payer && payer.options.every(o => !o.default));
});

test("The form defaults to the caller, keeps payer and creator separate and splits every cent", () => {
  const fields = modal(id + ":0:" + date, blank(date, 2)).data.components;
  assert.equal(fields.length, 5);
  const payer = fields[2].component;
  assert.ok("options" in payer && payer.options[1].default);
  const draft = fromForm(date, [
    { component: { custom_id: "item", value: "Dinner" } },
    { component: { custom_id: "payer", values: ["4"] } },
    { component: { custom_id: "people", values: ["all"] } },
    { component: { custom_id: "amount", value: "70,01" } },
    { component: { custom_id: "notes", value: "tax included" } },
  ]);
  const fallback = expense(draft);
  assert.ok(typeof fallback !== "string" && fallback.createdById === 4);
  const body = expense({ ...draft, creator: 2 });
  assert.ok(typeof body !== "string");
  assert.equal(body.createdById, 2);
  assert.equal(body.payers[0].userId, 4);
  assert.equal(body.notes, "tax included");
  assert.equal(body.shares.length, 7);
  assert.equal(body.shares[0].amountCents, 1001);
  assert.equal(body.shares.reduce((n, share) => n + share.amountCents, 0), 7001);
  for (const amount of ["-10", "0", "1.222", "10+", "100000000"]) {
    const msg = preview(id + ":1", { ...draft, amount });
    assert.deepEqual(msg.components[0].components.map(c => "label" in c && c.label), ["Edit", "Cancel"]);
  }
});

test("Discord text uses the author's identity and never silently flattens unsupported splits", () => {
  const parsed: VoiceParsedEntry = {
    date, entryType: "expense", mode: "standard", item: "Sushi", totalAmount: 126.50, notes: null,
    splitMode: "even", payers: [], shares: [-1, 3, 4].map(userId => ({ userId, amount: null })),
    pretaxAmounts: [], settlementFrom: null, settlementTo: null, settlementAmount: null,
    multipleEntriesDetected: false, warnings: [],
  };
  const draft = fromText(parsed, 2)!;
  assert.deepEqual(draft.people, [2, 3, 4]);
  assert.equal(draft.payer, 2);
  assert.match(preview(id + ":1", draft).content, /Calvin · \$42.17/);
  const unresolved = fromText(parsed)!;
  assert.equal(typeof expense(unresolved), "string");
  assert.equal(preview(id + ":1", unresolved).components[0].components[0].custom_id, "speaker:" + id + ":1");
  assert.deepEqual(identify(unresolved, 2), draft);
  assert.deepEqual(identify(unresolved, 3).people, [3, 4]);
  assert.equal(fromText({ ...parsed, requiresWeb: true }, 2), null);
  assert.equal(fromText({ ...parsed, splitMode: "explicit" }, 2), null);
  assert.equal(fromText({ ...parsed, entryType: "settlement" }, 2), null);
  assert.equal(fromText({ ...parsed, multipleEntriesDetected: true }, 2), null);
  assert.equal(typeof expense({ ...draft, people: [] }), "string");
});
