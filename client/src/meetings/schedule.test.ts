import { describe, expect, it } from "vitest";
import type { BleepMeeting } from "../types";
import { applyMeetingResponse, dueCheckIn, dueMeeting, mergeMeeting, readMeeting, readResponse, readSharedMeeting, sharedMeeting } from "./schedule";

const event: BleepMeeting = {
  id: "00000000-0000-4000-8000-000000000001",
  host: "a".repeat(32),
  guest: "b".repeat(32),
  title: "BleepMeet",
  description: "Private invite",
  start: Date.UTC(2026, 11, 10, 10),
  end: Date.UTC(2026, 11, 10, 11),
  zone: "Africa/Johannesburg",
  media: "video",
  revision: 0,
};

describe("encrypted meeting payloads", () => {
  it("keeps UTC instants and rejects malformed invitations", () => {
    expect(readMeeting(event)).toEqual(event);
    expect(readMeeting({ ...event, end: event.start })).toBeNull();
    expect(readMeeting({ ...event, zone: "Unknown/Zone" })).toBeNull();
    expect(readMeeting({ ...event, guest: event.host })).toBeNull();
  });

  it("rejects stale revisions and participant changes and keeps cancellations", () => {
    const moved = { ...event, title: "Rescheduled", revision: 1 };
    expect(mergeMeeting(event, moved)).toBe(moved);
    expect(mergeMeeting(moved, event)).toBe(moved);
    expect(mergeMeeting(moved, { ...event, guest: "c".repeat(32), cancelled: true })).toBe(moved);
    const cancelled = { ...event, cancelled: true, revision: 2 };
    expect(mergeMeeting(moved, cancelled)).toBe(cancelled);
    expect(mergeMeeting(cancelled, { ...moved, revision: 3 })).toBe(cancelled);
  });

  it("binds replies to the invitation version and preserves the newest reply on sync", () => {
    const accepted = { choice: "accepted", at: event.start - 1000 } as const;
    const declined = { choice: "declined", at: event.start - 500 } as const;
    const replied = applyMeetingResponse(event, event.revision, accepted);
    expect(replied.response).toEqual(accepted);
    expect(mergeMeeting(event, replied)).toEqual(replied);
    const updated = applyMeetingResponse(replied, event.revision, declined);
    expect(mergeMeeting(updated, replied)).toEqual(updated);
    expect(applyMeetingResponse({ ...event, revision: 1 }, 0, declined).response).toBeUndefined();
    expect(applyMeetingResponse({ ...event, cancelled: true }, 0, declined).response).toBeUndefined();
    expect(readResponse({ choice: "maybe", at: event.start })).toBeUndefined();
  });

  it("preserves tentative replies in shared history without invalidating the legacy invitation", () => {
    const meeting: BleepMeeting = { ...event, response: { choice: "tentative", at: event.start - 1 } };
    const shared = sharedMeeting(meeting);
    expect(shared.response).toBeUndefined();
    expect(readMeeting(shared)).not.toBeNull();
    expect(readSharedMeeting(shared)).toEqual(meeting);
    const accepted = { choice: "accepted", at: meeting.response!.at } as const;
    const updated = applyMeetingResponse(meeting, meeting.revision, accepted);
    expect(updated.response).toEqual(accepted);
    expect(applyMeetingResponse(updated, meeting.revision, meeting.response!)).toBe(updated);
  });

  it("shows missed check-ins only to the selected contact without implying an arrival failed", () => {
    const item = { ...event, checkIn: true };
    expect(dueCheckIn(item, event.guest, event.start - 1)).toBe(false);
    expect(dueCheckIn(item, event.host, event.start)).toBe(false);
    expect(dueCheckIn(item, event.guest, event.start)).toBe(true);
    expect(dueCheckIn({ ...item, arrivedAt: event.start }, event.guest, event.start + 1)).toBe(false);
    expect(dueCheckIn({ ...item, cancelled: true }, event.guest, event.start + 1)).toBe(false);
    expect(dueMeeting([item], {}, event.start - 1)).toBeUndefined();
  });

  it("stops monitoring after a decline and ignores a late arrival on that device", () => {
    const checkIn = { ...event, checkIn: true };
    const declined = applyMeetingResponse(checkIn, 0, { choice: "declined", at: event.start });
    expect(dueCheckIn(declined, event.guest, event.start + 1)).toBe(false);
    expect(mergeMeeting(declined, { ...checkIn, revision: 1, arrivedAt: event.start + 1 })).toBe(declined);
    expect(applyMeetingResponse(declined, 0, { choice: "accepted", at: event.start + 1 })).toBe(declined);
    const arrived = { ...checkIn, arrivedAt: event.start, revision: 1 };
    expect(applyMeetingResponse(arrived, 1, { choice: "declined", at: event.start + 1 })).toBe(arrived);
  });

  it("reminds once per revision for an upcoming meeting and ignores declines and cancellations", () => {
    const now = event.start - 14 * 60_000;
    const receipts = { [event.id]: event.revision };
    expect(dueMeeting([event], {}, now)).toBe(event);
    expect(dueMeeting([event], receipts, now)).toBeUndefined();
    expect(dueMeeting([{ ...event, revision: 1 }], receipts, now)?.revision).toBe(1);
    expect(dueMeeting([{ ...event, cancelled: true }], {}, now)).toBeUndefined();
    expect(dueMeeting([{ ...event, response: { choice: "declined", at: now } }], {}, now)).toBeUndefined();
    expect(dueMeeting([event], {}, event.start + 1)).toBeUndefined();
  });
});
