import type { BleepMeeting } from "../types";

export function readMeeting(value: unknown): BleepMeeting | null {
  if (!value || typeof value !== "object") return null;
  const m = value as Partial<BleepMeeting>;
  if (typeof m.id !== "string" || !/^[a-f0-9-]{36}$/.test(m.id) ||
      typeof m.host !== "string" || !/^[a-f0-9]{32}$/.test(m.host) ||
      typeof m.guest !== "string" || !/^[a-f0-9]{32}$/.test(m.guest) || m.host === m.guest ||
      typeof m.title !== "string" || !m.title.trim() || m.title.length > 100 ||
      typeof m.description !== "string" || m.description.length > 1000 ||
      typeof m.zone !== "string" || m.zone.length > 80 ||
      typeof m.start !== "number" || !Number.isSafeInteger(m.start) || m.start <= 0 ||
      typeof m.end !== "number" || !Number.isSafeInteger(m.end) || m.end <= m.start || m.end - m.start > 86400_000 ||
      !Number.isSafeInteger(m.revision) || (m.revision ?? -1) < 0 ||
      (m.media !== "audio" && m.media !== "video") || (m.cancelled !== undefined && typeof m.cancelled !== "boolean")) return null;
  try { new Intl.DateTimeFormat(undefined, { timeZone: m.zone }); }
  catch { return null; }
  if (m.checkIn !== undefined && m.checkIn !== true) return null;
  if (m.arrivedAt !== undefined && (!m.checkIn || !Number.isSafeInteger(m.arrivedAt) || m.arrivedAt <= 0)) return null;
  if (m.response !== undefined && !readResponse(m.response)) return null;
  return m as BleepMeeting;
}

type SharedMeeting = BleepMeeting & { tentativeAt?: number };

export function sharedMeeting(meeting: BleepMeeting): SharedMeeting {
  if (meeting.response?.choice !== "tentative") return meeting;
  const { response, ...legacy } = meeting;
  return { ...legacy, tentativeAt: response.at };
}

export function readSharedMeeting(value: SharedMeeting): BleepMeeting | null {
  if (!value || typeof value !== "object") return null;
  const { tentativeAt, ...meeting } = value;
  const tentative = readResponse({ choice: "tentative", at: tentativeAt });
  return readMeeting({ ...meeting, response: meeting.response ?? tentative });
}

export function mergeMeeting(current: BleepMeeting | undefined, incoming: BleepMeeting): BleepMeeting {
  if (!current) return incoming;
  if (current.host !== incoming.host || current.guest !== incoming.guest || current.checkIn !== incoming.checkIn || current.cancelled ||
      (current.arrivedAt && incoming.arrivedAt !== current.arrivedAt)) return current;
  if (current.checkIn && current.response?.choice === "declined" && incoming.arrivedAt) return current;
  if (incoming.cancelled || incoming.revision > current.revision) return incoming;
  if (incoming.revision === current.revision && incoming.response) {
    return applyMeetingResponse(current, incoming.revision, incoming.response);
  }
  return current;
}

export function readResponse(value: unknown): BleepMeeting["response"] {
  if (!value || typeof value !== "object") return undefined;
  const response = value as NonNullable<BleepMeeting["response"]>;
  if ((response.choice !== "accepted" && response.choice !== "tentative" && response.choice !== "declined") ||
    !Number.isSafeInteger(response.at) || response.at <= 0) return undefined;
  return { choice: response.choice, at: response.at };
}

export function applyMeetingResponse(meeting: BleepMeeting, revision: number, response: NonNullable<BleepMeeting["response"]>): BleepMeeting {
  if (meeting.cancelled || meeting.revision !== revision) return meeting;
  const current = meeting.response;
  if (meeting.checkIn && (response.choice === "tentative" || (meeting.arrivedAt && response.choice === "declined") ||
    current?.choice === "declined")) return meeting;
  const priority = { tentative: 0, accepted: 1, declined: 2 };
  if (current && (current.at > response.at || (current.at === response.at &&
    priority[current.choice] >= priority[response.choice]))) return meeting;
  return { ...meeting, response };
}

export function dueMeeting(meetings: BleepMeeting[], receipts: Record<string, number>, now: number): BleepMeeting | undefined {
  return meetings.filter((meeting) => !meeting.checkIn && !meeting.cancelled && meeting.response?.choice !== "declined" &&
    meeting.start >= now && meeting.start - now <= 15 * 60_000 && receipts[meeting.id] !== meeting.revision)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))[0];
}

export function dueCheckIn(meeting: BleepMeeting, guest: string, now: number): boolean {
  return meeting.checkIn === true && meeting.guest === guest && !meeting.cancelled &&
    !meeting.arrivedAt && meeting.response?.choice !== "declined" && now >= meeting.start;
}
