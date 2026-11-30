import { sha512 } from "@noble/hashes/sha2.js";
import { concat, utf8 } from "./bytes";

/** One side of a safety number. ML-KEM is included only when it is 1184 bytes. */
export type SafetyParty = {
  ed: Uint8Array;
  x: Uint8Array;
  mlkem?: Uint8Array | null;
};

const PREFIX = utf8("BLEEP-SAFETY-v2|");

function partyBytes(p: SafetyParty): Uint8Array {
  const mlkem = p.mlkem && p.mlkem.length === 1184 ? p.mlkem : new Uint8Array(0);
  const flag = new Uint8Array([mlkem.length === 1184 ? 1 : 0]);
  return concat(p.ed, p.x, flag, mlkem);
}

function cmp(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * 60 decimal digits, 12 groups of 5.
 * SHA-512 of the domain-separated, sorted party encodings.
 * Each group is a 5-byte big-endian integer mod 100000.
 * X25519 is always included. ML-KEM is included when that party has a key.
 */
export function safetyNumber(a: SafetyParty, b: SafetyParty): string {
  const pa = partyBytes(a);
  const pb = partyBytes(b);
  const [x, y] = cmp(pa, pb) <= 0 ? [pa, pb] : [pb, pa];
  const digest = sha512(concat(PREFIX, x, y));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = n * 256 + digest[i * 5 + j];
    groups.push(String(n % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}

export function safetyShort(n: string): string {
  return n.split(" ").slice(0, 3).join(" ");
}
