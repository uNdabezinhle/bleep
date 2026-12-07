import { expect, it } from "vitest";
import { b64e } from "./bytes";
import { identityFromSeed } from "./keys";
import { openVaultBackup, sealVaultBackup } from "./vaultBackup";

it("restores the same identity and binds the encrypted backup to its mailbox and passkey", () => {
  const seed = new Uint8Array(16).fill(4);
  const secret = new Uint8Array(32).fill(5);
  const mailbox = identityFromSeed("Bleep", seed).mailboxId;
  const row = {
    mailbox_id: mailbox, credential_id: "credential", salt: b64e(new Uint8Array(32).fill(6)),
    nonce: b64e(new Uint8Array(12).fill(7)),
  };
  const backup = sealVaultBackup(row, secret, {
    seed: b64e(seed), name: "Bleep", prekeys: { spk: { id: 1, sk: "test-sk", pk: "test-pk" }, opks: [] },
  });
  expect(openVaultBackup(backup, secret, mailbox).seed).toEqual(seed);
  expect(openVaultBackup(backup, secret, mailbox).identity.displayName).toBe("Bleep");
  expect(() => openVaultBackup(backup, secret, "different")).toThrow();
  expect(() => openVaultBackup(backup, new Uint8Array(32), mailbox)).toThrow();
  expect(() => openVaultBackup({ ...backup, credential_id: "other" }, secret, mailbox)).toThrow();
});
