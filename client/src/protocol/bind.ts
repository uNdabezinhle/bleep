import { b64d, ctEq } from "./bytes";
import { mlkemMessage, registrationMessage, spkMessage, verify } from "./keys";

export type RelayIdentityRow = {
  mailbox_id: string;
  identity_ed25519_b64: string;
  identity_x25519_b64: string;
  registration_sig_b64?: string | null;
  identity_mlkem_b64?: string | null;
  mlkem_sig_b64?: string | null;
};

export type CheckedIdentity = {
  ed: Uint8Array;
  x: Uint8Array;
  mlkem: Uint8Array | null;
};

function checkedKem(ed: Uint8Array, pubB64?: string | null, sigB64?: string | null): Uint8Array | null {
  if (!pubB64) return null;
  const pub = b64d(pubB64);
  const sig = sigB64 ? b64d(sigB64) : null;
  if (pub.length !== 1184 || !sig || !verify(ed, mlkemMessage(pub), sig)) {
    throw new Error("This contact's ML-KEM key does not check out.");
  }
  return pub;
}

/** Handle, short-id, and directory rows. The registration signature is required. */
export function verifyRelayIdentity(row: RelayIdentityRow): CheckedIdentity {
  const ed = b64d(row.identity_ed25519_b64);
  const x = b64d(row.identity_x25519_b64);
  const sig = row.registration_sig_b64 ? b64d(row.registration_sig_b64) : null;
  if (ed.length !== 32 || x.length !== 32 || !sig || !verify(ed, registrationMessage(row.mailbox_id, x), sig)) {
    throw new Error("This contact's identity signature does not check out.");
  }
  return { ed, x, mlkem: checkedKem(ed, row.identity_mlkem_b64, row.mlkem_sig_b64) };
}

export type PrekeyBundle = {
  mailbox_id: string;
  identity_ed25519_b64: string;
  identity_x25519_b64: string;
  registration_sig_b64?: string | null;
  identity_mlkem_b64?: string | null;
  mlkem_sig_b64?: string | null;
  signed_prekey: { key_id: number; pub_b64: string; sig_b64: string };
};

/**
 * The bundle's identity must be the contact we already stored.
 * The signed prekey and any ML-KEM key must verify under that Ed25519 key.
 * A registration signature, when the relay has one, must verify too.
 */
export function assertPrekeyBundle(
  peer: { mailboxId: string; edPk: string; xPk: string },
  bundle: PrekeyBundle,
): { spk: Uint8Array; mlkem: Uint8Array | null } {
  const ed = b64d(bundle.identity_ed25519_b64);
  const x = b64d(bundle.identity_x25519_b64);
  if (ed.length !== 32 || x.length !== 32 || !ctEq(ed, b64d(peer.edPk)) || !ctEq(x, b64d(peer.xPk))) {
    throw new Error("Identity key does not match this contact.");
  }
  if (bundle.mailbox_id !== peer.mailboxId) {
    throw new Error("Identity key does not match this contact.");
  }
  if (bundle.registration_sig_b64) {
    if (!verify(ed, registrationMessage(bundle.mailbox_id, x), b64d(bundle.registration_sig_b64))) {
      throw new Error("This contact's identity signature does not check out.");
    }
  }
  const spk = b64d(bundle.signed_prekey.pub_b64);
  const spkSig = b64d(bundle.signed_prekey.sig_b64);
  if (
    spk.length !== 32 ||
    !verify(ed, spkMessage(bundle.signed_prekey.key_id, spk), spkSig)
  ) {
    throw new Error("Signed prekey failed verification.");
  }
  return { spk, mlkem: checkedKem(ed, bundle.identity_mlkem_b64, bundle.mlkem_sig_b64) };
}
