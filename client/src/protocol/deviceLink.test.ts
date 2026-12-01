import { expect, it } from "vitest";
import { b64e } from "./bytes";
import { freshRecoverySeed, freshX, identityFromSeed } from "./keys";
import { openDeviceLink, parseDeviceLink, sealDeviceLink } from "./deviceLink";

it("opens the pairing vector shared with Android", () => {
  const link = parseDeviceLink("BLEEP-LINK1:abababababababababababababababab:b5835af53b0381179c096d2d3388cc9f:MdSras7slhE3kXA3k25gcW-sVzr-lNnahKgCBEjfwRI");
  const transfer = "V9tLNZ8jrl4Ubk4lEgVnBHIlBjSMFQwUdT0Mkz0E1CE.CgoKCgoKCgoKCgoK.ffmWDOolp0OKVo9yIuN-0sCt8aLfD6knZoaIrgAO1LSeUJO92mOHcjVg9sLFTup0qMSQqF5B_MVw4H7NB6y7MA.q9N7X7hcE7cNBqoBGPaw-wxPW5dTjC8W3wnPdVe80e6AWaInXsXmmEMMTp_YLvPSVqzqbc0F4I_ri-4sCS4vDA";
  const opened = openDeviceLink(link, new Uint8Array(32).fill(8), "FEiwJjZV2vLyykYX-z2clgqcZAorSoz5FYAMc3Wu45o", transfer);
  expect(opened.seed).toEqual(new Uint8Array(16).fill(7));
  expect(opened.identity.displayName).toBe("Bleep");
});

it("transfers only to the intended ephemeral key and pairing request", () => {
  const seed = freshRecoverySeed();
  const identity = identityFromSeed("Bleep", seed);
  const recipient = freshX();
  const link = parseDeviceLink(`BLEEP-LINK1:${"ab".repeat(16)}:${identity.mailboxId}:${b64e(recipient.pk)}`);
  const identityKey = b64e(identity.edPk);
  const transfer = sealDeviceLink(link, identity, seed);
  expect(openDeviceLink(link, recipient.sk, identityKey, transfer).seed).toEqual(seed);
  expect(() => openDeviceLink(link, freshX().sk, identityKey, transfer)).toThrow();
  expect(() => openDeviceLink({ ...link, id: "cd".repeat(16) }, recipient.sk, identityKey, transfer)).toThrow();
  const [sender, nonce, ciphertext, signature] = transfer.split(".");
  const edited = `${sender}.${nonce}.${ciphertext[0] === "A" ? "B" : "A"}${ciphertext.slice(1)}.${signature}`;
  expect(() => openDeviceLink(link, recipient.sk, identityKey, edited)).toThrow();
});
