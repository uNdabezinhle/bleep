import { describe, expect, it } from "vitest";
import { b64e } from "./bytes";
import { assertPrekeyBundle, verifyRelayIdentity } from "./bind";
import { freshX, generateIdentity, mlkemMessage, registrationMessage, sign, spkMessage } from "./keys";
import { pqPublic } from "./pq";
import { b64d } from "./bytes";

function rowFor(id: ReturnType<typeof generateIdentity>) {
  const kem = pqPublic(id.pqSeed!);
  return {
    mailbox_id: id.mailboxId,
    identity_ed25519_b64: b64e(id.edPk),
    identity_x25519_b64: b64e(id.xPk),
    registration_sig_b64: b64e(sign(id.edSk, registrationMessage(id.mailboxId, id.xPk))),
    identity_mlkem_b64: b64e(kem),
    mlkem_sig_b64: b64e(sign(id.edSk, mlkemMessage(kem))),
  };
}

describe("relay identity binding", () => {
  it("accepts a signed lookup and rejects a substituted X25519 key", () => {
    const id = generateIdentity("ada");
    const row = rowFor(id);
    const checked = verifyRelayIdentity(row);
    expect(checked.x).toEqual(id.xPk);
    expect(checked.mlkem).toHaveLength(1184);
    const swapped = freshX();
    expect(() =>
      verifyRelayIdentity({ ...row, identity_x25519_b64: b64e(swapped.pk) }),
    ).toThrow(/identity signature/);
    expect(() => verifyRelayIdentity({ ...row, registration_sig_b64: "" })).toThrow(/identity signature/);
    expect(() => verifyRelayIdentity({ ...row, mlkem_sig_b64: b64e(new Uint8Array(64)) })).toThrow(/ML-KEM/);
  });

  it("rejects a signed prekey the contact did not sign", () => {
    const id = generateIdentity("bob");
    const row = rowFor(id);
    const spk = freshX();
    const peer = { mailboxId: id.mailboxId, edPk: row.identity_ed25519_b64, xPk: row.identity_x25519_b64 };
    const bundle = {
      ...row,
      signed_prekey: {
        key_id: 1,
        pub_b64: b64e(spk.pk),
        sig_b64: b64e(sign(id.edSk, spkMessage(1, spk.pk))),
      },
    };
    expect(assertPrekeyBundle(peer, bundle).spk).toEqual(spk.pk);
    const forged = freshX();
    expect(() =>
      assertPrekeyBundle(peer, {
        ...bundle,
        signed_prekey: { ...bundle.signed_prekey, sig_b64: b64e(sign(id.edSk, spkMessage(1, forged.pk))) },
      }),
    ).toThrow(/Signed prekey/);
    const other = freshX();
    expect(() =>
      assertPrekeyBundle(peer, { ...bundle, identity_x25519_b64: b64e(other.pk) }),
    ).toThrow(/does not match/);
    expect(b64d(bundle.signed_prekey.pub_b64)).toEqual(spk.pk);
  });
});
