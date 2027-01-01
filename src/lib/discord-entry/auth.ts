import { createPublicKey, verify } from "node:crypto";
import { USERS } from "@/lib/users";

export const snowflake = /^\d{17,20}$/;

export type Member = {
  nick?: string | null;
  user?: { id: string; global_name?: string | null; username?: string };
};

// Names are editable suggestions only. Draft ownership always uses the Discord ID.
export function suggestedUser(member: Member) {
  const name = member.nick || member.user?.global_name || member.user?.username;
  return USERS.find(u => u.name.toLowerCase() === name?.trim().toLowerCase())?.id;
}

export function validSignature(headers: Headers, body: Buffer, key: string) {
  const timestamp = headers.get("x-signature-timestamp") ?? "";
  const signature = headers.get("x-signature-ed25519") ?? "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !/^[a-f\d]{128}$/i.test(signature) || !/^[a-f\d]{64}$/i.test(key)) return false;
  const publicKey = createPublicKey({
    format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key, "hex").toString("base64url") },
  });
  return verify(null, Buffer.concat([Buffer.from(timestamp), body]), publicKey, Buffer.from(signature, "hex"));
}
