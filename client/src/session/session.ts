import { expireMute } from "../chat/prefs";
import { b64d, b64e, fromUtf8 } from "../protocol/bytes";
import { assertPrekeyBundle, verifyRelayIdentity, type RelayIdentityRow } from "../protocol/bind";
import {
  authMessage,
  bleepCode,
  freshX,
  generateIdentity,
  mlkemMessage,
  parseBleepCode,
  REGION,
  registrationMessage,
  sign,
  spkMessage,
  verify,
  type Identity,
} from "../protocol/keys";
import {
  dumpRatchet,
  encodePt,
  initAlice,
  initBob,
  loadRatchet,
  ratchetDecrypt,
  ratchetEncrypt,
  x3dhAlice,
  x3dhBob,
  type RatchetState,
} from "../protocol/ratchet";
import { hybridRoot, pqDecaps, pqEncaps, pqPublic } from "../protocol/pq";
import { decodeInner, encodeInner, openOuter, sealOuter, signInner, verifyInner } from "../protocol/seal";
import { safetyNumber } from "../protocol/safety";
import { api } from "../net/api";
import type { Message, Peer, SessionRec, Thread, VaultSnapshot } from "../types";
import { inspectDraft, type Hit } from "../guardian/engine";

export type SpkHold = { id: number; sk: Uint8Array; pk: Uint8Array };
export type OpkHold = { id: number; sk: Uint8Array; pk: Uint8Array };

export async function registerOnRelay(id: Identity, spk: SpkHold, opks: OpkHold[]) {
  const body = {
    mailbox_id: id.mailboxId,
    identity_ed25519_b64: b64e(id.edPk),
    identity_x25519_b64: b64e(id.xPk),
    signed_prekey: {
      key_id: spk.id,
      pub_b64: b64e(spk.pk),
      sig_b64: b64e(sign(id.edSk, spkMessage(spk.id, spk.pk))),
    },
    one_time_prekeys: opks.map((k) => ({ key_id: k.id, pub_b64: b64e(k.pk) })),
    registration_sig_b64: b64e(sign(id.edSk, registrationMessage(id.mailboxId, id.xPk))),
    ...mlkemFields(id),
  };
  return api.register(body) as Promise<{ token: string; mailbox_id: string; region: string; short_id?: string }>;
}

function mlkemFields(id: Identity): { identity_mlkem_b64: string; mlkem_sig_b64: string } | Record<string, never> {
  if (!id.pqSeed || id.pqSeed.length !== 64) return {};
  const pub = pqPublic(id.pqSeed);
  return { identity_mlkem_b64: b64e(pub), mlkem_sig_b64: b64e(sign(id.edSk, mlkemMessage(pub))) };
}

export function ownMlkem(id: Identity): Uint8Array | null {
  if (!id.pqSeed || id.pqSeed.length !== 64) return null;
  return pqPublic(id.pqSeed);
}

/** Keep a verified ML-KEM key. A change after verification blocks sending. */
export function rememberMlkem(peer: Peer, mlkem: Uint8Array | null | undefined): void {
  if (!mlkem || mlkem.length !== 1184) return;
  const next = b64e(mlkem);
  if (peer.mlkemPk === next) return;
  const had = Boolean(peer.mlkemPk);
  peer.mlkemPk = next;
  if (had || peer.verified) {
    peer.verified = false;
    peer.safetyChanged = true;
  }
}

export function peerFromRelay(row: RelayIdentityRow, label: string, handle?: string): Peer {
  const checked = verifyRelayIdentity(row);
  const peer: Peer = {
    mailboxId: row.mailbox_id,
    edPk: b64e(checked.ed),
    xPk: b64e(checked.x),
    handle,
    displayName: label,
    verified: false,
    blocked: false,
    accepted: false,
    region: REGION,
  };
  if (checked.mlkem) peer.mlkemPk = b64e(checked.mlkem);
  return peer;
}

export async function login(
  id: Identity,
  device?: { id: string; credential: string },
): Promise<{ token: string; shortId: string; handle: string }> {
  const ch = await api.challenge();
  const sig = b64e(sign(id.edSk, authMessage(id.mailboxId, ch.nonce)));
  const tok = (await api.token({
    mailbox_id: id.mailboxId,
    nonce: ch.nonce,
    signature_b64: sig,
    device_id: device?.id,
    device_credential: device?.credential,
  })) as { token: string; short_id?: string; handle?: string | null };
  return { token: tok.token, shortId: tok.short_id || "", handle: tok.handle || "" };
}

export function makePrekeys(n = 20): { spk: SpkHold; opks: OpkHold[] } {
  const s = freshX();
  const spk = { id: 1, sk: s.sk, pk: s.pk };
  const opks = Array.from({ length: n }, (_, i) => {
    const k = freshX();
    return { id: i + 1, sk: k.sk, pk: k.pk };
  });
  return { spk, opks };
}

export function peerFromCode(code: string): Peer {
  const p = parseBleepCode(code);
  return {
    mailboxId: p.mailboxId,
    edPk: b64e(p.edPk),
    xPk: b64e(p.xPk),
    displayName: p.mailboxId.slice(0, 6),
    verified: false,
    blocked: false,
    accepted: false,
    region: p.region,
  };
}

function getRatchet(snap: VaultSnapshot, peerId: string): RatchetState | null {
  const rec = snap.sessions[peerId];
  if (!rec) return null;
  return loadRatchet(rec.ratchet);
}

function putRatchet(snap: VaultSnapshot, peerId: string, st: RatchetState, extra: Partial<SessionRec> = {}) {
  const prev = snap.sessions[peerId];
  snap.sessions[peerId] = {
    ...prev,
    ...extra,
    peerMailboxId: peerId,
    ratchet: dumpRatchet(st),
    established: extra.established ?? prev?.established ?? true,
  };
}

export async function ensureAliceSession(
  snap: VaultSnapshot,
  token: string,
  peer: Peer,
  spkHold: SpkHold,
): Promise<RatchetState> {
  const existing = getRatchet(snap, peer.mailboxId);
  if (existing && snap.sessions[peer.mailboxId]?.established) return existing;
  const bundle = await api.prekey(peer.mailboxId, token);
  const checked = assertPrekeyBundle(peer, bundle);
  const storedPeer = snap.peers[peer.mailboxId];
  if (checked.mlkem) {
    rememberMlkem(peer, checked.mlkem);
    if (storedPeer && storedPeer !== peer) rememberMlkem(storedPeer, checked.mlkem);
  }
  const eph = freshX();
  const bobSpk = checked.spk;
  const bobOpk = bundle.one_time_prekey ? b64d(bundle.one_time_prekey.pub_b64) : null;
  let sk = x3dhAlice(snap.identity.xSk, eph.sk, b64d(peer.xPk), bobSpk, bobOpk);
  let pqCt: string | undefined;
  if (checked.mlkem && snap.identity.pqSeed && snap.identity.pqSeed.length === 64) {
    const enc = pqEncaps(checked.mlkem);
    sk = hybridRoot(sk, enc.sharedSecret);
    pqCt = b64e(enc.cipherText);
  }
  const st = initAlice(sk, bobSpk);
  putRatchet(snap, peer.mailboxId, st, {
    established: true,
    pendingEphSk: b64e(eph.sk),
    pendingSpkId: bundle.signed_prekey.key_id,
    pendingOpkId: bundle.one_time_prekey?.key_id,
    theirSpk: bundle.signed_prekey.pub_b64,
    pqCt,
  });
  // stash eph pub on the state via a side field on session
  (snap.sessions[peer.mailboxId] as SessionRec & { ephPk?: string }).ephPk = b64e(eph.pk);
  void spkHold;
  return st;
}

export type Payload =
  | { kind: "text"; text: string; id: string; expireSec?: number | null; forwarded?: boolean; viewOnce?: boolean; replyTo?: string; replyText?: string; groupId?: string; chamber?: boolean }
  | { kind: "photo" | "voice" | "file"; text: string; id: string; mime: string; name: string; bytesB64: string; expireSec?: number | null; viewOnce?: boolean; replyTo?: string; replyText?: string; groupId?: string; chamber?: boolean }
  | {
      kind: "intro";
      text: string;
      displayName: string;
      handle?: string;
      id: string;
      chamber?: boolean;
      burnAt?: number;
      ephCode?: string;
      groupId?: string;
      groupName?: string;
    }
  | { kind: "react"; id: string; target: string; emoji: string }
  | { kind: "receipt"; id: string; upTo: string }
  | { kind: "typing"; id: string }
  | { kind: "ctrl"; id: string; op: string; data?: unknown }
  | { kind: "call"; id: string; phase: "offer" | "answer" | "ice" | "hangup" | "missed"; sdp?: string; candidate?: string; media?: "audio" | "video"; bleepNumber?: string }
  | { kind: "location"; id: string; text: string; lat: number; lon: number; until: number }
  | { kind: "poll"; id: string; question: string; options: string[]; groupId: string }
  | { kind: "vote"; id: string; pollId: string; option: number; groupId: string }
  | { kind: "poll-close"; id: string; pollId: string; groupId: string };

export async function sendSealed(
  snap: VaultSnapshot,
  token: string,
  peer: Peer,
  payload: Payload,
  opts: { ttl?: number; spk?: SpkHold; opkMap?: Map<number, OpkHold> } = {},
): Promise<void> {
  const wasEstablished = Boolean(snap.sessions[peer.mailboxId]?.established);
  try {
    const st = await ensureAliceSession(snap, token, peer, opts.spk ?? { id: 1, sk: snap.identity.xSk, pk: snap.identity.xPk });
    const rec = snap.sessions[peer.mailboxId] as SessionRec & { ephPk?: string };
    const { header, ciphertext } = ratchetEncrypt(st, encodePt(payload));
    putRatchet(snap, peer.mailboxId, st, rec);
    const stored = snap.sessions[peer.mailboxId] as SessionRec & { ephPk?: string };
    const isPk = Boolean(stored.pendingEphSk);
    const kemPub = isPk ? ownMlkem(snap.identity) : null;
    const inner = signInner(snap.identity, {
      v: 1,
      t: payload.kind === "intro" ? "intro" : isPk ? "pkmsg" : "msg",
      sid: b64e(snap.identity.edPk),
      spk: b64e(snap.identity.xPk),
      mid: snap.identity.mailboxId,
      ek: stored.ephPk,
      used_opk: stored.pendingOpkId,
      used_spk: stored.pendingSpkId,
      pq: isPk ? stored.pqCt : undefined,
      ikem: kemPub ? b64e(kemPub) : undefined,
      ikem_sig: kemPub ? b64e(sign(snap.identity.edSk, mlkemMessage(kemPub))) : undefined,
      h: header,
      ct: b64e(ciphertext),
      ts: Date.now(),
    });
    if (isPk) {
      stored.pendingEphSk = undefined;
      stored.ephPk = undefined;
      stored.pqCt = undefined;
    }
    const blob = sealOuter(b64d(peer.xPk), encodeInner(inner));
    await api.drop(token, {
      dest_mailbox_id: peer.mailboxId,
      blob_b64: b64e(blob),
      ttl_seconds: opts.ttl ?? 36 * 3600,
    });
  } catch (err) {
    // A failed first drop must not keep a session that can no longer introduce.
    if (!wasEstablished) delete snap.sessions[peer.mailboxId];
    throw err;
  }
}

export type Incoming = {
  payload: Payload;
  fromEd: Uint8Array;
  fromX: Uint8Array;
  innerType: string;
  mailboxId: string;
  mlkem?: Uint8Array;
};

export type OpenedMail = { ack: boolean; incoming: Incoming | null };

export function openIncoming(
  snap: VaultSnapshot,
  blobB64: string,
  holds: { spk: SpkHold; opks: OpkHold[] },
): Incoming | null {
  return openForAck(snap, blobB64, holds).incoming;
}

/**
 * ack is true when this mailbox can never open the envelope (outer decrypt,
 * malformed inner, bad signature) or after the ratchet opens. A ratchet miss
 * stays, so another device that has the session can still open it.
 */
export function openForAck(
  snap: VaultSnapshot,
  blobB64: string,
  holds: { spk: SpkHold; opks: OpkHold[] },
): OpenedMail {
  let innerBytes: Uint8Array;
  try {
    innerBytes = openOuter(snap.identity.xSk, b64d(blobB64));
  } catch {
    return { ack: true, incoming: null };
  }
  let inner: ReturnType<typeof decodeInner>;
  try {
    inner = decodeInner(innerBytes);
  } catch {
    return { ack: true, incoming: null };
  }
  if (!inner?.sid || !inner.sig || !inner.ct || !inner.h) return { ack: true, incoming: null };
  if (!verifyInner(inner)) return { ack: true, incoming: null };
  const fromEd = b64d(inner.sid);
  const fromX = b64d(inner.spk);
  const peerId = inner.mid || findPeerId(snap, fromEd) || "pending:" + b64e(fromEd).slice(0, 12);
  const mlkem = signedKem(fromEd, inner.ikem, inner.ikem_sig);

  let st = getRatchet(snap, peerId);
  const fresh = !st;
  let usedOpk: number | undefined;
  if (!st) {
    if (inner.t !== "pkmsg" && inner.t !== "intro") return { ack: false, incoming: null };
    if (!inner.ek) return { ack: false, incoming: null };
    const aliceEph = b64d(inner.ek);
    const opk = inner.used_opk != null ? holds.opks.find((k) => k.id === inner.used_opk) : undefined;
    if (inner.used_opk != null && !opk) return { ack: false, incoming: null };
    let sk = x3dhBob(snap.identity.xSk, holds.spk.sk, fromX, aliceEph, opk?.sk ?? null);
    if (inner.pq) {
      if (!snap.identity.pqSeed || snap.identity.pqSeed.length !== 64) return { ack: false, incoming: null };
      try {
        sk = hybridRoot(sk, pqDecaps(b64d(inner.pq), snap.identity.pqSeed));
      } catch {
        return { ack: false, incoming: null };
      }
    }
    st = initBob(sk, holds.spk.sk, holds.spk.pk);
    usedOpk = opk?.id;
  }
  let pt: Uint8Array;
  try {
    pt = ratchetDecrypt(st, inner.h, b64d(inner.ct));
  } catch {
    return { ack: false, incoming: null };
  }
  putRatchet(snap, peerId, st);
  if (fresh && usedOpk != null) {
    snap.prekeys.opks = snap.prekeys.opks.filter((k) => k.id !== usedOpk);
  }
  const payload = JSON.parse(fromUtf8(pt)) as Payload;
  return { ack: true, incoming: { payload, fromEd, fromX, innerType: inner.t, mailboxId: peerId, mlkem } };
}

function signedKem(ed: Uint8Array, pubB64?: string, sigB64?: string): Uint8Array | undefined {
  if (!pubB64 || !sigB64) return undefined;
  try {
    const pub = b64d(pubB64);
    if (pub.length !== 1184 || !verify(ed, mlkemMessage(pub), b64d(sigB64))) return undefined;
    return pub;
  } catch {
    return undefined;
  }
}

function findPeerId(snap: VaultSnapshot, edPk: Uint8Array): string | null {
  const want = b64e(edPk);
  for (const p of Object.values(snap.peers)) {
    if (p.edPk === want) return p.mailboxId;
  }
  return null;
}

export function dmThreadId(a: string, b: string): string {
  return ["dm", ...[a, b].sort()].join(":");
}

export function upsertPeer(snap: VaultSnapshot, peer: Peer): void {
  const prev = snap.peers[peer.mailboxId];
  snap.peers[peer.mailboxId] = { ...peer, ...prev, ...peer };
}

export function appendMsg(snap: VaultSnapshot, msg: Message): void {
  const list = snap.messages[msg.threadId] ?? [];
  if (list.some((m) => m.id === msg.id)) return;
  list.push(msg);
  snap.messages[msg.threadId] = list;
  const th = snap.threads[msg.threadId];
  if (th) {
    th.lastAt = msg.at;
    th.lastPreview = msg.deleted ? "Deleted" : msg.kind === "voice" ? "Voice note" : msg.kind === "photo" ? "Photo" : msg.text.slice(0, 80);
    expireMute(th);
    if (!msg.fromMe && !th.muted) th.unread += 1;
  }
}

export function ensureDmThread(snap: VaultSnapshot, peer: Peer): Thread {
  const id = dmThreadId(snap.identity.mailboxId, peer.mailboxId);
  if (!snap.threads[id]) {
    snap.threads[id] = {
      id,
      kind: "dm",
      peerMailboxId: peer.mailboxId,
      title: peer.displayName,
      lastPreview: "",
      lastAt: Date.now(),
      unread: 0,
      pinned: false,
      muted: false,
      archived: false,
      disappearingSec: null,
      receipts: true,
      typing: true,
      draft: "",
    };
  }
  return snap.threads[id];
}

export function guardianForSend(
  snap: VaultSnapshot,
  text: string,
  files: { name: string; mime: string; bytes: Uint8Array }[],
  peer?: Peer,
): Hit[] {
  if (snap.settings.guardianMode === "off") return [];
  return inspectDraft({
    text,
    files,
    peerVerified: peer?.verified ?? false,
    safetyJustChanged: Boolean(peer?.lastSafety && !peer.verified),
  });
}

export function myCode(id: Identity): string {
  return bleepCode(id);
}

export function pairSafety(me: Identity, peer: Peer): string {
  const mine = ownMlkem(me);
  const theirs = peer.mlkemPk ? b64d(peer.mlkemPk) : null;
  const kemReady = Boolean(mine && theirs && theirs.length === 1184);
  return safetyNumber(
    { ed: me.edPk, x: me.xPk, mlkem: kemReady ? mine : null },
    { ed: b64d(peer.edPk), x: b64d(peer.xPk), mlkem: kemReady ? theirs : null },
  );
}

export { generateIdentity, REGION };
