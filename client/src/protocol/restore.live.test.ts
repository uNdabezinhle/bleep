import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { api } from "../net/api";
import { makePrekeys, registerOnRelay } from "../session/session";
import { b64d, b64e, fromUtf8, utf8 } from "./bytes";
import { openDeviceLink, parseDeviceLink, sealDeviceLink } from "./deviceLink";
import { aeadDecrypt, aeadEncrypt, authMessage, freshNonce, freshX, historyKey, identityFromSeed, sign } from "./keys";
import { createRecoveryKeyBackup, openRecoveryKeyBackup, type VaultBackup } from "./vaultBackup";

const relay = process.env.BLEEP_RESTORE_TEST_RELAY;
const directory = process.env.BLEEP_RESTORE_TEST_DIR;
const recoveryKey = b64e(new Uint8Array(32).fill(29));
const password = "LocalRestoreOnly-721";

describe.skipIf(!relay || !directory)("live cross-client mailbox restore", () => {
  it("restores through a device or a recovery key in both directions", async () => {
    expect(relay).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    vi.stubEnv("VITE_RELAY_BASE", relay!);
    const save = (name: string, value: string) => writeFile(join(directory!, name), value);
    const wait = (name: string) => vi.waitFor(async () => {
      const value = (await readFile(join(directory!, name), "utf8")).trim();
      if (!value) throw new Error("Waiting for " + name);
      return value;
    }, { timeout: 30_000, interval: 100 });
    const login = (email: string) => api.loginAccount(email + "@example.test", password) as Promise<{
      account_token: string; restore_otp_required: boolean; mailbox_id: string;
    }>;
    const verify = async (email: string) => {
      const account = await login(email);
      expect(account.restore_otp_required).toBe(true);
      await api.sendRestoreCode(account.account_token);
      return { ...account, ...(await api.verifyRestoreCode(account.account_token, "012345")) };
    };
    const enroll = async (token: string, identity: ReturnType<typeof identityFromSeed>, linkId?: string) => {
      const { nonce } = await api.challenge();
      return api.addDevice(token, {
        nonce, mailbox_id: identity.mailboxId, label: "Browser", link_id: linkId,
        signature_b64: b64e(sign(identity.edSk, authMessage(identity.mailboxId, nonce))),
      }) as Promise<{ device_id: string; mailbox_id: string; token: string }>;
    };
    const setup = async (name: string, value: number) => {
      const seed = new Uint8Array(16).fill(value);
      const identity = identityFromSeed("Web Device", seed);
      const { spk, opks } = makePrekeys(8);
      await registerOnRelay(identity, spk, opks);
      const device = await enroll((await login(name)).account_token, identity);
      const prekeys = {
        spk: { id: spk.id, sk: b64e(spk.sk), pk: b64e(spk.pk) },
        opks: opks.map(({ id, sk, pk }) => ({ id, sk: b64e(sk), pk: b64e(pk) })),
      };
      return { identity, device, seed, prekeys };
    };

    try {
      const web = await setup("web-pair", 112);
      const webBackup = await setup("web-key", 113);
      const encryptedBackup = createRecoveryKeyBackup(webBackup.identity.mailboxId, recoveryKey,
        { seed: b64e(webBackup.seed), name: webBackup.identity.displayName, prekeys: webBackup.prekeys });
      await api.saveVaultBackup(webBackup.device.token, encryptedBackup);
      const nonce = freshNonce();
      await api.putHistory(webBackup.device.token, { generation: 1, nonce_b64: b64e(nonce),
        blob_b64: b64e(aeadEncrypt(historyKey(webBackup.seed), nonce, utf8(JSON.stringify({
          kind: "shared-v1", displayName: "Recovered Web History",
        })))) });
      await save("web-pair-device", web.device.device_id);
      await save("web-key-device", webBackup.device.device_id);
      await save("web-pair-ready", web.identity.mailboxId);
      await save("web-key-ready", webBackup.identity.mailboxId);

      const androidMailbox = await wait("android-pair-ready");
      const account = await verify("android-pair");
      const pair = freshX();
      const key = b64e(pair.pk);
      const created = await api.createDeviceLink(account.account_token, key);
      const link = { id: created.id, mailbox: created.mailbox_id, key };
      await save("web-pair-code", `BLEEP-LINK1:${link.id}:${link.mailbox}:${key}`);
      const androidLink = parseDeviceLink(await wait("android-pair-code"));
      await api.approveDeviceLink(web.device.token, androidLink.id, androidLink.key,
        sealDeviceLink(androidLink, web.identity, web.seed, web.prekeys));
      await save("web-pair-approved", "yes");
      const { transfer } = await api.deviceLink(account.account_token, link.id);
      const linked = openDeviceLink(link, pair.sk, created.identity_key, transfer);
      expect(linked.identity.mailboxId).toBe(androidMailbox);
      expect((await enroll(account.account_token, linked.identity, link.id)).mailbox_id).toBe(androidMailbox);

      const backedUpMailbox = await wait("android-key-ready");
      const recovery = await verify("android-key");
      const { backup } = await api.vaultBackup(recovery.account_token) as { backup: VaultBackup };
      const restored = openRecoveryKeyBackup(backup, backedUpMailbox, recoveryKey);
      const device = await enroll(recovery.account_token, restored.identity);
      expect(device.mailbox_id).toBe(backedUpMailbox);
      const history = await api.history(device.token);
      expect(history.generation).toBeGreaterThan(0);
      const opened = aeadDecrypt(historyKey(restored.seed), b64d(history.nonce_b64), b64d(history.blob_b64));
      expect(JSON.parse(fromUtf8(opened)).kind).toBe("shared-v1");
      expect(await wait("android-done")).toBe(webBackup.identity.mailboxId);
    } finally { vi.unstubAllEnvs(); }
  }, 85_000);
});
