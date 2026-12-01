import { b64d, b64e, ctEq, fromUtf8, utf8 } from "./bytes";
import { aeadDecrypt, aeadEncrypt, dh, freshNonce, freshX, identityFromSeed, kdf, sign, verify, type Identity } from "./keys";

export type LinkCode = { id: string; mailbox: string; key: string };
export type LinkPrekeys = { spk: { id: number; sk: string; pk: string }; opks: { id: number; sk: string; pk: string }[] };

export function parseDeviceLink(value: string): LinkCode {
  const match = /^BLEEP-LINK1:([a-f0-9]{32}):([a-f0-9]{32}):([A-Za-z0-9_-]{43})$/.exec(value.trim());
  if (!match) throw new Error("Invalid device link.");
  return { id: match[1], mailbox: match[2], key: match[3] };
}

function binding(link: LinkCode, senderKey: string, nonce: string) {
  return utf8(`BLEEP-LINK1:${link.id}:${link.mailbox}:${link.key}:${senderKey}:${nonce}`);
}

export function sealDeviceLink(link: LinkCode, identity: Identity, seed: Uint8Array, prekeys?: LinkPrekeys): string {
  if (identity.mailboxId !== link.mailbox) throw new Error("This link belongs to a different account.");
  const sender = freshX();
  const publicKey = b64e(sender.pk);
  const nonce = freshNonce();
  const context = binding(link, publicKey, b64e(nonce));
  const key = kdf(dh(sender.sk, b64d(link.key)), context, "bleep-device-link-v1");
  const contents = utf8(JSON.stringify({ seed: b64e(seed), name: identity.displayName, prekeys }));
  const ciphertext = b64e(aeadEncrypt(key, nonce, contents, context));
  const signature = b64e(sign(identity.edSk, utf8(`${fromUtf8(context)}:${ciphertext}`)));
  return [publicKey, b64e(nonce), ciphertext, signature].join(".");
}

export function openDeviceLink(link: LinkCode, secret: Uint8Array, identityKey: string, envelope: string) {
  const parts = envelope.split(".");
  if (parts.length !== 4) throw new Error("Invalid pairing transfer.");
  const [publicKey, nonce, ciphertext, signature] = parts;
  const context = binding(link, publicKey, nonce);
  const identity = b64d(identityKey);
  if (!verify(identity, utf8(`${fromUtf8(context)}:${ciphertext}`), b64d(signature))) {
    throw new Error("Invalid pairing signature.");
  }
  const key = kdf(dh(secret, b64d(publicKey)), context, "bleep-device-link-v1");
  const contents = JSON.parse(fromUtf8(aeadDecrypt(key, b64d(nonce), b64d(ciphertext), context))) as {
    seed: string; name: string; prekeys?: LinkPrekeys;
  };
  const seed = b64d(contents.seed);
  const derived = identityFromSeed(contents.name, seed);
  if (seed.length !== 16 || derived.mailboxId !== link.mailbox || !ctEq(derived.edPk, identity)) {
    throw new Error("Pairing transfer does not match this account.");
  }
  return { seed, identity: derived, prekeys: contents.prekeys };
}
