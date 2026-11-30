import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hex } from "./bytes";
import { identityFromSeed } from "./keys";
import { pqPublic } from "./pq";
import { safetyNumber, type SafetyParty } from "./safety";

type Vector = {
  seed_a_hex: string;
  seed_b_hex: string;
  safety_number: string;
  safety_number_no_mlkem: string;
  mailbox_id: string;
};

const vector = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../testdata/safety-v2.json"), "utf8"),
) as Vector;

function party(seedHex: string, mlkem: boolean): SafetyParty {
  const seed = Uint8Array.from(seedHex.match(/../g)!.map((b) => parseInt(b, 16)));
  const id = identityFromSeed("bleep", seed);
  return { ed: id.edPk, x: id.xPk, mlkem: mlkem ? pqPublic(id.pqSeed!) : null };
}

describe("safety number v2", () => {
  it("matches the shared vector on both orders", () => {
    const a = party(vector.seed_a_hex, true);
    const b = party(vector.seed_b_hex, true);
    expect(safetyNumber(a, b)).toBe(vector.safety_number);
    expect(safetyNumber(b, a)).toBe(vector.safety_number);
    expect(safetyNumber(a, b).split(" ")).toHaveLength(12);
    expect(safetyNumber(a, b)).toMatch(/^(?:\d{5} ){11}\d{5}$/);
  });

  it("changes when the X25519 key changes and when ML-KEM is omitted", () => {
    const a = party(vector.seed_a_hex, true);
    const b = party(vector.seed_b_hex, true);
    const bare = safetyNumber(
      { ed: a.ed, x: a.x, mlkem: null },
      { ed: b.ed, x: b.x, mlkem: null },
    );
    expect(bare).toBe(vector.safety_number_no_mlkem);
    expect(bare).not.toBe(vector.safety_number);
    const flipped = safetyNumber(a, { ...b, x: Uint8Array.from(b.x).map((n, i) => (i === 0 ? n ^ 1 : n)) });
    expect(flipped).not.toBe(vector.safety_number);
  });

  it("derives the vector mailbox id", () => {
    const seed = Uint8Array.from(vector.seed_a_hex.match(/../g)!.map((b) => parseInt(b, 16)));
    const id = identityFromSeed("bleep", seed);
    expect(id.mailboxId).toBe(vector.mailbox_id);
    expect(hex(id.edPk)).toHaveLength(64);
  });
});
