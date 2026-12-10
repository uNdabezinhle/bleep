import { asAB, b64d, b64e, ctEq, fromUtf8, utf8 } from "./bytes";
import { aeadDecrypt, aeadEncrypt, freshNonce, identityFromSeed, kdf } from "./keys";
import type { LinkPrekeys } from "./deviceLink";

export type VaultBackup = {
  mailbox_id: string;
  credential_id: string;
  salt: string;
  nonce: string;
  ciphertext: string;
};

type BackupContents = { seed: string; name: string; prekeys: LinkPrekeys };
type PrfInputs = AuthenticationExtensionsClientInputs & { prf: { eval?: { first: ArrayBuffer } } };
type PrfOutputs = AuthenticationExtensionsClientOutputs & { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

export const canUseRecoveryPasskey = () =>
  window.isSecureContext && typeof PublicKeyCredential !== "undefined" && Boolean(navigator.credentials);
export const RECOVERY_KEY_KIND = "recovery-key-v1";
export const makeVaultRecoveryKey = () => b64e(random());

const random = () => crypto.getRandomValues(new Uint8Array(32));
const context = (row: Omit<VaultBackup, "ciphertext">) =>
  utf8(`BLEEP-VAULT-BACKUP-v1|${row.mailbox_id}|${row.credential_id}|${row.salt}`);

export function sealVaultBackup(row: Omit<VaultBackup, "ciphertext">, secret: Uint8Array, contents: BackupContents): VaultBackup {
  const aad = context(row);
  const key = kdf(secret, b64d(row.salt), "bleep-vault-backup-v1");
  return { ...row, ciphertext: b64e(aeadEncrypt(key, b64d(row.nonce), utf8(JSON.stringify(contents)), aad)) };
}

export function openVaultBackup(row: VaultBackup, secret: Uint8Array, mailbox: string) {
  if (row.mailbox_id !== mailbox) throw new Error("This backup belongs to a different mailbox.");
  const key = kdf(secret, b64d(row.salt), "bleep-vault-backup-v1");
  const contents = JSON.parse(fromUtf8(aeadDecrypt(key, b64d(row.nonce), b64d(row.ciphertext), context(row)))) as BackupContents;
  const seed = b64d(contents.seed);
  if (seed.length !== 16) throw new Error("Invalid vault backup.");
  const identity = identityFromSeed(contents.name, seed);
  if (identity.mailboxId !== mailbox) throw new Error("The backup key does not match this mailbox.");
  return { seed, identity, prekeys: contents.prekeys };
}

async function evaluate(row: Pick<VaultBackup, "credential_id" | "salt">): Promise<Uint8Array> {
  if (!canUseRecoveryPasskey()) throw new Error("Passkey recovery is unavailable in this browser.");
  const id = b64d(row.credential_id);
  const extensions: PrfInputs = { prf: { eval: { first: asAB(b64d(row.salt)) } } };
  const credential = await navigator.credentials.get({ publicKey: {
    challenge: asAB(random()),
    allowCredentials: [{ type: "public-key", id: asAB(id) }],
    userVerification: "required",
    extensions,
    timeout: 60_000,
  } });
  if (!(credential instanceof PublicKeyCredential) || !ctEq(id, new Uint8Array(credential.rawId))) {
    throw new Error("Select the passkey used to set up Bleep recovery.");
  }
  const first = (credential.getClientExtensionResults() as PrfOutputs).prf?.results?.first;
  if (!first || first.byteLength !== 32) throw new Error("This passkey provider cannot unlock Bleep backups.");
  return new Uint8Array(first);
}

export async function createVerifiedVaultBackup(mailbox: string, contents: BackupContents): Promise<VaultBackup> {
  if (!canUseRecoveryPasskey()) throw new Error("Passkey recovery is unavailable in this browser.");
  const extensions: PrfInputs = { prf: {} };
  const credential = await navigator.credentials.create({ publicKey: {
    challenge: asAB(random()),
    rp: { name: "Bleep vault recovery" },
    user: { id: asAB(random()), name: "bleep-vault-recovery", displayName: "Bleep vault recovery" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    attestation: "none",
    timeout: 60_000,
    extensions,
  } });
  if (!(credential instanceof PublicKeyCredential) || !(credential.getClientExtensionResults() as PrfOutputs).prf?.enabled) {
    throw new Error("This passkey provider does not support Bleep recovery.");
  }
  const row = {
    mailbox_id: mailbox, credential_id: b64e(new Uint8Array(credential.rawId)),
    salt: b64e(random()), nonce: b64e(freshNonce()),
  };
  const secret = await evaluate(row);
  try {
    const backup = sealVaultBackup(row, secret, contents);
    const verify = await evaluate(row);
    try {
      if (!ctEq(openVaultBackup(backup, verify, mailbox).seed, b64d(contents.seed))) throw new Error("Backup verification failed.");
    } finally {
      verify.fill(0);
    }
    return backup;
  } finally {
    secret.fill(0);
  }
}

export async function recoverVaultBackup(row: VaultBackup, mailbox: string) {
  if (row.mailbox_id !== mailbox) throw new Error("This backup belongs to a different mailbox.");
  const secret = await evaluate(row);
  try {
    return openVaultBackup(row, secret, mailbox);
  } finally {
    secret.fill(0);
  }
}

function decodeRecoveryKey(value: string): Uint8Array {
  const clean = value.trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(clean)) throw new Error("Enter the complete Bleep recovery key.");
  const key = b64d(clean);
  if (key.length !== 32 || b64e(key) !== clean) throw new Error("Invalid Bleep recovery key.");
  return key;
}

export function createRecoveryKeyBackup(mailbox: string, value: string, contents: BackupContents): VaultBackup {
  const secret = decodeRecoveryKey(value);
  try {
    const backup = sealVaultBackup({
      mailbox_id: mailbox, credential_id: RECOVERY_KEY_KIND, salt: b64e(random()), nonce: b64e(freshNonce()),
    }, secret, contents);
    if (!ctEq(openVaultBackup(backup, secret, mailbox).seed, b64d(contents.seed))) throw new Error("Backup verification failed.");
    return backup;
  } finally { secret.fill(0); }
}

export function openRecoveryKeyBackup(backup: VaultBackup, mailbox: string, value: string) {
  if (backup.credential_id !== RECOVERY_KEY_KIND) throw new Error("This backup requires a passkey.");
  const secret = decodeRecoveryKey(value);
  try { return openVaultBackup(backup, secret, mailbox); }
  catch { throw new Error("This recovery key could not open the vault."); }
  finally { secret.fill(0); }
}
