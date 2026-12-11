import { REGION } from "../protocol/keys";

function base(): string {
  return (import.meta.env.VITE_RELAY_BASE as string | undefined) || "";
}

const headers = (token?: string): Record<string, string> => {
  const h: Record<string, string> = {
    "content-type": "application/json",
    "X-Bleep-Region": REGION,
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
};

export class RegionMismatch extends Error {
  pinned: string;
  constructor(pinned: string, got: string) {
    super(`Pinned to ${pinned}, relay said ${got}. Fail closed.`);
    this.pinned = pinned;
  }
}

async function req(path: string, init: RequestInit = {}) {
  const res = await fetch(base() + path, init);
  if (res.status === 421) {
    const body = await res.json().catch(() => ({}));
    throw new RegionMismatch(body?.detail?.pinned ?? REGION, body?.detail?.got ?? "?");
  }
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`${res.status} ${t}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const api = {
  live: (token: string | undefined, path: string, method = "GET", body?: unknown) =>
    req("/v1/live" + path, { headers: headers(token), method, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" }),
  liveChatUrl: (id: string) => {
    const url = new URL(base() + "/v1/live/broadcasts/" + encodeURIComponent(id) + "/chat", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.href;
  },
  marketplace: (token: string, path = "", method = "GET", body?: unknown) =>
    req("/v1/marketplace/listings" + path, { headers: headers(token), method, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" }),
  community: (token: string, path = "", method = "GET", body?: unknown) =>
    req("/v1/communities" + path, { headers: headers(token), method, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store" }),
  uploadCommunityMedia: (token: string, path: string, file: File) =>
    req("/v1/communities" + path + "/media", { method: "PUT", headers: { ...headers(token), "content-type": file.type }, body: file }),
  communityMedia: async (token: string, path: string) => {
    const response = await fetch(base() + "/v1/communities" + path + "/media", { headers: headers(token), cache: "no-store" });
    if (!response.ok) throw new Error("Attachment unavailable.");
    return response.blob();
  },
  health: () => req("/v1/health", { headers: headers() }),
  challenge: () => req("/v1/auth/challenge", { headers: headers() }),
  token: (body: unknown) =>
    req("/v1/auth/token", { method: "POST", headers: headers(), body: JSON.stringify(body) }),
  register: (body: unknown) =>
    req("/v1/mailboxes", { method: "POST", headers: headers(), body: JSON.stringify(body) }),
  prekey: (mailboxId: string, token: string) =>
    req(`/v1/mailboxes/${mailboxId}/prekey`, { headers: headers(token) }),
  drop: (token: string, body: unknown) =>
    req("/v1/mail", { method: "POST", headers: headers(token), body: JSON.stringify(body) }),
  fetch: async (token: string, cursor?: string | null) => {
    const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const res = await fetch(base() + "/v1/mail" + q, {
      headers: { ...(headers(token) as Record<string, string>), "X-Bleep-Retain": "1" },
    });
    if (res.status === 421) {
      const body = await res.json().catch(() => ({}));
      throw new RegionMismatch(body?.detail?.pinned ?? REGION, body?.detail?.got ?? "?");
    }
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    const items = (await res.json()) as { id: string; blob_b64: string }[];
    return { items, nextCursor: res.headers.get("X-Bleep-Next-Cursor") };
  },
  ackMail: (token: string, ids: string[]) =>
    req("/v1/mail/ack", { method: "POST", headers: headers(token), body: JSON.stringify({ ids: ids.slice(0, 50) }) }),
  pushKey: (token: string) => req("/v1/push/vapid", { headers: headers(token) }),
  putPush: (token: string, body: unknown) =>
    req("/v1/push", { method: "PUT", headers: headers(token), body: JSON.stringify(body) }),
  channels: (token: string, q = "") => req(`/v1/channels?q=${encodeURIComponent(q)}`, { headers: headers(token) }),
  createChannel: (token: string, name: string) =>
    req("/v1/channels", { method: "POST", headers: headers(token), body: JSON.stringify({ name }) }),
  channelPosts: (token: string, id: string) => req(`/v1/channels/${id}/posts`, { headers: headers(token) }),
  postChannel: (token: string, id: string, text: string, name: string) =>
    req(`/v1/channels/${id}/posts`, { method: "POST", headers: headers(token), body: JSON.stringify({ text, name }) }),
  unlink: (mailboxId: string, token: string) =>
    req(`/v1/mailboxes/${mailboxId}/unlink`, { method: "POST", headers: headers(token) }),
  publishHandle: (token: string, handle: string) =>
    req("/v1/handles", { method: "PUT", headers: headers(token), body: JSON.stringify({ handle }) }),
  resolveHandle: (token: string, handle: string) =>
    req(`/v1/handles/${encodeURIComponent(handle)}`, { headers: headers(token) }),
  resolveShort: (token: string, shortId: string) =>
    req(`/v1/ids/${encodeURIComponent(shortId)}`, { headers: headers(token) }),
  bleepNumber: (token: string) =>
    req("/v1/bleep-numbers/me", { headers: headers(token), cache: "no-store" }) as Promise<{ number: string | null; enabled: boolean }>,
  setBleepNumber: (token: string, enabled: boolean) =>
    req("/v1/bleep-numbers/me", { method: "PUT", headers: headers(token), body: JSON.stringify({ enabled }) }) as Promise<{ number: string | null; enabled: boolean }>,
  resolveBleepNumber: (token: string, number: string) =>
    req("/v1/bleep-numbers/resolve", { method: "POST", headers: headers(token), body: JSON.stringify({ number }) }),
  createLogin: (email: string, password: string, username?: string) =>
    req("/v1/accounts", { method: "POST", headers: headers(), body: JSON.stringify({ email, password, username }) }),
  loginAccount: (email: string, password: string) =>
    req("/v1/accounts/login", { method: "POST", headers: headers(), body: JSON.stringify({ email, password }) }),
  changePassword: (accountToken: string, current_password: string, new_password: string) =>
    req("/v1/accounts/password", {
      method: "POST",
      headers: headers(accountToken),
      body: JSON.stringify({ current_password, new_password }),
    }),
  sendRestoreCode: (token: string) =>
    req("/v1/accounts/restore-code", { method: "POST", headers: headers(token) }),
  verifyRestoreCode: (token: string, code: string) =>
    req("/v1/accounts/restore-code/verify", { method: "POST", headers: headers(token), body: JSON.stringify({ code }) }) as Promise<{ account_token: string }>,
  createDeviceLink: (token: string, recipient_key: string) =>
    req("/v1/accounts/device-links", { method: "POST", headers: headers(token), body: JSON.stringify({ recipient_key }) }),
  vaultBackup: (token: string) =>
    req("/v1/accounts/vault-backup", { headers: headers(token), cache: "no-store" }),
  vaultBackupStatus: (token: string) =>
    req("/v1/accounts/vault-backup/status", { headers: headers(token), cache: "no-store" }),
  saveVaultBackup: (token: string, body: unknown) =>
    req("/v1/accounts/vault-backup", { method: "PUT", headers: headers(token), body: JSON.stringify(body) }),
  removeVaultBackup: (token: string) =>
    req("/v1/accounts/vault-backup", { method: "DELETE", headers: headers(token) }),
  deviceLink: (token: string, id: string) =>
    req(`/v1/accounts/device-links/${id}`, { headers: headers(token), cache: "no-store" }),
  approveDeviceLink: (token: string, id: string, key: string, transfer: string) =>
    req(`/v1/accounts/device-links/${id}/${key}`, { method: "PUT", headers: headers(token), body: JSON.stringify({ transfer }) }),
  deleteDeviceLink: (token: string, id: string) =>
    req(`/v1/accounts/device-links/${id}`, { method: "DELETE", headers: headers(token) }),
  addDevice: (accountToken: string, body: unknown) =>
    req("/v1/accounts/devices", { method: "POST", headers: headers(accountToken), body: JSON.stringify(body) }),
  devices: (token: string) => req("/v1/accounts/devices", { headers: headers(token) }),
  revokeDevice: (token: string, deviceId: string) =>
    req(`/v1/accounts/devices/${deviceId}/revoke`, { method: "POST", headers: headers(token), body: "{}" }),
  eraseDeviceRemote: (token: string, deviceId: string) =>
    req(`/v1/accounts/devices/${deviceId}/erase`, { method: "POST", headers: headers(token), body: "{}" }),
  recover: (email: string) =>
    req("/v1/accounts/recover", { method: "POST", headers: headers(), body: JSON.stringify({ email }) }),
  recoverComplete: (token: string, password: string) =>
    req("/v1/accounts/recover/complete", { method: "POST", headers: headers(), body: JSON.stringify({ token, password }) }),
  history: (token: string) => req("/v1/history", { headers: headers(token) }),
  putHistory: (token: string, body: unknown) =>
    req("/v1/history", { method: "PUT", headers: headers(token), body: JSON.stringify(body) }),
  directory: (token: string, q: string) =>
    req(`/v1/directory?q=${encodeURIComponent(q)}`, { headers: headers(token) }),
  dropHandle: (token: string) => req("/v1/handles", { method: "DELETE", headers: headers(token) }),
  closeAccount: (accountToken: string, password: string) =>
    req("/v1/accounts/close", { method: "POST", headers: headers(accountToken), body: JSON.stringify({ password }) }),
  confirmAccount: (token: string) =>
    req("/v1/accounts/confirm", { method: "POST", headers: headers(), body: JSON.stringify({ token }) }),
  putHistoryFile: (token: string, fileId: string, body: unknown) =>
    req(`/v1/history/files/${encodeURIComponent(fileId)}`, { method: "PUT", headers: headers(token), body: JSON.stringify(body) }),
  getHistoryFile: (token: string, fileId: string) =>
    req(`/v1/history/files/${encodeURIComponent(fileId)}`, { headers: headers(token) }),
  listHistoryExtras: (token: string) => req("/v1/history/extras", { headers: headers(token) }),
  getHistoryExtra: (token: string, extraId: string) =>
    req(`/v1/history/extras/${encodeURIComponent(extraId)}`, { headers: headers(token) }),
  putHistoryExtra: (token: string, extraId: string, body: unknown) =>
    req(`/v1/history/extras/${encodeURIComponent(extraId)}`, {
      method: "PUT",
      headers: headers(token),
      body: JSON.stringify(body),
    }),
};

export function wakeUrl(token: string): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/v1/wake?token=${encodeURIComponent(token)}`;
}
