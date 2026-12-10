import type { Identity } from "./protocol/keys";
import type { SerializedRatchet } from "./protocol/ratchet";
import type { GuardianMode } from "./guardian/engine";

export type Peer = {
  mailboxId: string;
  edPk: string;
  xPk: string;
  /** Verified ML-KEM-768 public key, base64url. Absent when the contact has none. */
  mlkemPk?: string;
  displayName: string;
  handle?: string;
  nickname?: string;
  verified: boolean;
  lastSafety?: string;
  safetyChanged?: boolean;
  blocked: boolean;
  accepted: boolean;
  region: string;
  avatarId?: string;
};

export type ThreadKind = "dm" | "group" | "chamber" | "status";

export type Thread = {
  id: string;
  kind: ThreadKind;
  peerMailboxId?: string;
  title: string;
  lastPreview: string;
  lastAt: number;
  unread: number;
  pinned: boolean;
  muted: boolean;
  mutedUntil?: number | null;
  replyTo?: string;
  replyText?: string;
  archived: boolean;
  disappearingSec: number | null;
  receipts: boolean;
  typing: boolean;
  draft: string;
  peerTypingUntil?: number;
  chamberId?: string;
  groupId?: string;
  lockedStub?: boolean;
};

export type MsgKind = "text" | "photo" | "voice" | "file" | "system" | "call" | "location" | "poll";

export type Message = {
  id: string;
  threadId: string;
  fromMe: boolean;
  fromMailbox?: string;
  kind: MsgKind;
  text: string;
  at: number;
  expiresAt?: number;
  attachmentId?: string;
  mime?: string;
  name?: string;
  reacted?: string;
  edited?: boolean;
  deleted?: boolean;
  forwarded?: boolean;
  status?: "queued" | "sent" | "delivered" | "failed" | "read";
  viewOnce?: boolean;
  viewed?: boolean;
  replyTo?: string;
  replyText?: string;
  chamberInvite?: boolean;
  burnAt?: number;
  groupId?: string;
  groupName?: string;
  needsDownload?: boolean;
  lat?: number;
  lon?: number;
  until?: number;
  starred?: boolean;
  poll?: { question: string; options: string[]; closed?: boolean; votes?: Record<string, number> };
};

export type SessionRec = {
  peerMailboxId: string;
  ratchet: SerializedRatchet;
  established: boolean;
  pendingEphSk?: string;
  pendingSpkId?: number;
  pendingOpkId?: number;
  theirSpk?: string;
  pqCt?: string;
};

export type Settings = {
  pinHash?: never;
  autoLockSec: number;
  guardianMode: GuardianMode;
  lowData: boolean;
  lockScreenPreview: boolean;
  diagnostics: boolean;
  region: string;
  handle?: string;
  shortId?: string;
  recoverySeed?: string;
  deviceId?: string;
  deviceCredential?: string;
  accountEmail?: string;
  historyGeneration?: number;
  emailConfirmed?: boolean;
  confirmNote?: string;
  avatarId?: string;
};

export type ChamberMeta = {
  id: string;
  title: string;
  mailboxId: string;
  peerMailboxId?: string;
  burnAt: number;
  createdAt: number;
  unlocked: boolean;
  unread: number;
  relayToken?: string;
};

export type PrekeyHold = { id: number; sk: string; pk: string };

export type VaultSnapshot = {
  identity: Identity;
  peers: Record<string, Peer>;
  threads: Record<string, Thread>;
  messages: Record<string, Message[]>;
  sessions: Record<string, SessionRec>;
  /** Ratchet dumps shared across devices. A history pull stores these and does not load them into `sessions`. */
  sharedSessions?: Record<string, SerializedRatchet>;
  settings: Settings;
  requests: Message[];
  blocked: string[];
  chambers: Record<string, ChamberMeta>;
  statuses: StatusItem[];
  planSources?: Record<string, string>;
  meetings?: Record<string, BleepMeeting>;
  /** Reminder receipts are local to this encrypted vault, never shared. */
  meetingReminders?: Record<string, number>;
  /** Local channel follows. The relay does not keep a follower list. */
  followedChannels?: Record<string, string>;
  groups: Record<string, GroupState>;
  prekeys: { spk: PrekeyHold; opks: PrekeyHold[] };
  androidPocket?: unknown;
  androidPocketKnown?: boolean;
  /** Unsent text on this device. Not part of the shared history blob. */
  later?: { id: string; threadId: string; text: string; sendAt: number }[];
  /** Minutes from midnight. Not sent to the relay. */
  quietStartMin?: number | null;
  quietEndMin?: number | null;
  /** Mail alert on this device. Missing means on. Not sent to the relay. */
  alertSound?: boolean;
};

export type BleepMeeting = {
  id: string;
  host: string;
  guest: string;
  title: string;
  description: string;
  start: number;
  end: number;
  zone: string;
  media: "audio" | "video";
  revision: number;
  cancelled?: boolean;
  checkIn?: boolean;
  arrivedAt?: number;
  response?: { choice: "accepted" | "tentative" | "declined"; at: number };
};

export type StatusItem = {
  id: string;
  fromMailbox: string;
  fromName: string;
  text?: string;
  attachmentId?: string;
  mime?: string;
  name?: string;
  at: number;
  until: number;
  revision?: number;
  deleted?: boolean;
};

export type GroupState = {
  id: string;
  name: string;
  members: { mailboxId: string; edPk: string; role: "admin" | "member" }[];
  version: number;
};

export type OutboxItem = {
  id: string;
  destMailboxId: string;
  blobB64: string;
  ttl: number;
  createdAt: number;
};
