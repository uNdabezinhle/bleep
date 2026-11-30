import { describe, expect, it } from "vitest";
import { b64e } from "../protocol/bytes";
import { freshX, generateIdentity } from "../protocol/keys";
import { encodePt, initAlice, ratchetEncrypt, x3dhAlice } from "../protocol/ratchet";
import { encodeInner, sealOuter, signInner } from "../protocol/seal";
import { emptySnapshot } from "../store/vault";
import { openForAck, type OpkHold, type SpkHold } from "./session";

describe("mailbox open", () => {
  it("acks an envelope this mailbox cannot open", () => {
    const me = generateIdentity("me");
    const snap = emptySnapshot(me);
    const junk = b64e(new Uint8Array(80));
    const opened = openForAck(snap, junk, {
      spk: { id: 1, sk: me.xSk, pk: me.xPk },
      opks: [],
    });
    expect(opened.ack).toBe(true);
    expect(opened.incoming).toBeNull();
  });

  it("deletes the one-time prekey private key after the first open", () => {
    const alice = generateIdentity("alice");
    const bob = generateIdentity("bob");
    const spk = freshX();
    const opk = freshX();
    const eph = freshX();
    const sk = x3dhAlice(alice.xSk, eph.sk, bob.xPk, spk.pk, opk.pk);
    const st = initAlice(sk, spk.pk);
    const { header, ciphertext } = ratchetEncrypt(st, encodePt({ kind: "text", id: "m1", text: "hi" }));
    const inner = signInner(alice, {
      v: 1,
      t: "pkmsg",
      sid: b64e(alice.edPk),
      spk: b64e(alice.xPk),
      mid: alice.mailboxId,
      ek: b64e(eph.pk),
      used_opk: 7,
      h: header,
      ct: b64e(ciphertext),
      ts: 1,
    });
    const blob = sealOuter(bob.xPk, encodeInner(inner));
    const snap = emptySnapshot(bob);
    const hold: OpkHold = { id: 7, sk: opk.sk, pk: opk.pk };
    const spkHold: SpkHold = { id: 1, sk: spk.sk, pk: spk.pk };
    snap.prekeys = {
      spk: { id: 1, sk: b64e(spk.sk), pk: b64e(spk.pk) },
      opks: [{ id: 7, sk: b64e(opk.sk), pk: b64e(opk.pk) }, { id: 8, sk: b64e(opk.sk), pk: b64e(opk.pk) }],
    };
    const opened = openForAck(snap, b64e(blob), { spk: spkHold, opks: [hold, { id: 8, sk: opk.sk, pk: opk.pk }] });
    expect(opened.incoming?.payload).toMatchObject({ text: "hi" });
    expect(snap.prekeys.opks.map((k) => k.id)).toEqual([8]);
  });
});
