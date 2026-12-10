import { describe, expect, it, vi } from "vitest";
import { api } from "../net/api";
import { b64e } from "../protocol/bytes";
import { bleepCode, generateIdentity, identityFromSeed } from "../protocol/keys";
import { Runtime } from "../runtime";
import { makePrekeys, peerFromCode, registerOnRelay, sendSealed, upsertPeer } from "../session/session";
import { emptySnapshot } from "../store/vault";

const relay = process.env.BLEEP_DELIVERY_TEST_RELAY;
const androidRelay = process.env.BLEEP_ANDROID_INTEROP_RELAY;

async function testDevice(name: string, identity = generateIdentity(name)) {
  const keys = makePrekeys(8);
  const snapshot = emptySnapshot(identity);
  snapshot.prekeys = {
    spk: { id: keys.spk.id, sk: b64e(keys.spk.sk), pk: b64e(keys.spk.pk) },
    opks: keys.opks.map(({ id, sk, pk }) => ({ id, sk: b64e(sk), pk: b64e(pk) })),
  };
  const runtime = new Runtime();
  runtime.snap = snapshot;
  runtime.token = (await registerOnRelay(identity, keys.spk, keys.opks)).token;
  runtime.locked = false;
  snapshot.alertSound = false;
  return { runtime, snapshot, identity, token: runtime.token };
}

describe.skipIf(!relay)("live sealed meeting and status delivery", () => {
  it("round-trips RSVP, reschedule, cancellation, edits and out-of-order deletion", async () => {
    // This test creates mailboxes and sends messages. Run against a disposable
    // local relay, never a production deployment.
    expect(relay).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    vi.stubEnv("VITE_RELAY_BASE", relay!);
    try {
      expect((await api.health()).ok).toBe(true);
      const host = await testDevice("Host");
      const guest = await testDevice("Guest");
      const toGuest = { ...peerFromCode(bleepCode(guest.identity)), accepted: true };
      const toHost = { ...peerFromCode(bleepCode(host.identity)), accepted: true };
      upsertPeer(host.snapshot, toGuest);
      upsertPeer(guest.snapshot, toHost);
      const start = Date.now() + 14 * 60_000;
      const draft = {
        guest: guest.identity.mailboxId, title: "Private test meeting", description: "Sealed invitation",
        start, end: start + 30 * 60_000, zone: "Africa/Johannesburg", media: "audio" as const,
      };
      const sourceId = crypto.randomUUID();
      await host.runtime.scheduleMeeting(draft, undefined, false, sourceId);
      const [meetingId] = Object.keys(host.snapshot.meetings!);
      const incoming = await api.fetch(guest.token);
      expect(incoming.items).toHaveLength(1);
      expect(JSON.stringify(incoming.items)).not.toContain(draft.title);
      await guest.runtime.poll();
      expect(host.snapshot.planSources?.[meetingId]).toBe(sourceId);
      expect(guest.snapshot.planSources).toBeUndefined();
      expect(JSON.stringify(guest.snapshot.meetings)).not.toContain(sourceId);
      expect(guest.snapshot.meetings?.[meetingId]).toMatchObject({ title: draft.title, revision: 0 });
      await sendSealed(host.snapshot, host.token, toGuest, {
        kind: "ctrl", op: "bleep-meeting-rsvp", id: crypto.randomUUID(),
        data: { id: meetingId, revision: 0, response: { choice: "declined", at: Date.now() } },
      });
      await guest.runtime.poll();
      expect(guest.snapshot.meetings?.[meetingId].response).toBeUndefined();
      const firstReminder = guest.runtime.nextMeetingReminder();
      expect(firstReminder?.id).toBe(meetingId);
      const missedDeadline = start - 15 * 60_000;
      const missed = { ...guest.snapshot.meetings![meetingId], id: crypto.randomUUID(), checkIn: true,
        start: missedDeadline, end: missedDeadline + 1 };
      guest.snapshot.meetings![missed.id] = missed;
      expect(guest.runtime.nextMeetingReminder(firstReminder)?.id).toBe(meetingId);
      guest.runtime.acknowledgeMeetingReminder(meetingId, 0);
      expect(guest.runtime.nextMeetingReminder()?.id).toBe(missed.id);
      expect(guest.runtime.nextMeetingReminder()?.id).toBe(missed.id);
      guest.runtime.acknowledgeMeetingReminder(missed.id, missed.revision);
      expect(guest.runtime.nextMeetingReminder()).toBeUndefined();
      delete guest.snapshot.meetings![missed.id];

      await guest.runtime.respondToMeeting(meetingId, "accepted");
      await host.runtime.poll();
      expect(host.snapshot.meetings?.[meetingId].response?.choice).toBe("accepted");
      await host.runtime.scheduleMeeting({ ...draft, title: "Rescheduled" }, meetingId);
      await guest.runtime.poll();
      expect(guest.snapshot.meetings?.[meetingId]).toMatchObject({ title: "Rescheduled", revision: 1 });
      expect(guest.snapshot.meetings?.[meetingId].response).toBeUndefined();
      expect(guest.runtime.nextMeetingReminder()?.revision).toBe(1);
      await sendSealed(guest.snapshot, guest.token, toHost, {
        kind: "ctrl", op: "bleep-meeting-rsvp", id: crypto.randomUUID(),
        data: { id: meetingId, revision: 0, response: { choice: "declined", at: Date.now() } },
      });
      await host.runtime.poll();
      expect(host.snapshot.meetings?.[meetingId].response).toBeUndefined();
      await host.runtime.scheduleMeeting(draft, meetingId, true);
      await guest.runtime.poll();
      expect(guest.snapshot.meetings?.[meetingId].cancelled).toBe(true);
      await expect(guest.runtime.respondToMeeting(meetingId, "accepted")).rejects.toThrow();

      const deadline = Date.now() + 60_000;
      await host.runtime.scheduleMeeting({ ...draft, title: "Arrival check-in", description: "", checkIn: true,
        start: deadline, end: deadline + 1 });
      const checkIn = Object.values(host.snapshot.meetings!).find((meeting) => meeting.checkIn)!;
      expect(guest.snapshot.meetings?.[checkIn.id]).toBeUndefined();
      await guest.runtime.poll();
      expect(guest.snapshot.meetings?.[checkIn.id]).toMatchObject({ checkIn: true, start: deadline });
      await guest.runtime.respondToMeeting(checkIn.id, "accepted");
      await host.runtime.poll();
      expect(host.snapshot.meetings?.[checkIn.id].response?.choice).toBe("accepted");
      vi.stubEnv("VITE_RELAY_BASE", "http://127.0.0.1:1");
      await expect(host.runtime.confirmCheckIn(checkIn.id)).rejects.toThrow();
      expect(host.snapshot.meetings?.[checkIn.id].arrivedAt).toBeUndefined();
      vi.stubEnv("VITE_RELAY_BASE", relay!);
      await host.runtime.confirmCheckIn(checkIn.id);
      expect(host.snapshot.meetings?.[checkIn.id].arrivedAt).toBeGreaterThan(0);
      expect(host.snapshot.meetings?.[checkIn.id].response).toBeUndefined();
      expect(guest.snapshot.meetings?.[checkIn.id].arrivedAt).toBeUndefined();
      await guest.runtime.poll();
      expect(guest.snapshot.meetings?.[checkIn.id].arrivedAt).toBeGreaterThan(0);
      await guest.runtime.respondToMeeting(checkIn.id, "accepted");
      await host.runtime.poll();
      expect(host.snapshot.meetings?.[checkIn.id].response?.choice).toBe("accepted");

      await host.runtime.scheduleMeeting({ ...draft, title: "Declined check-in", description: "", checkIn: true,
        start: deadline, end: deadline + 1 });
      const declined = Object.values(host.snapshot.meetings!).find((item) => item.title === "Declined check-in")!;
      await guest.runtime.poll();
      await guest.runtime.respondToMeeting(declined.id, "accepted");
      await guest.runtime.respondToMeeting(declined.id, "declined");
      await host.runtime.poll();
      expect(host.snapshot.meetings?.[declined.id].response?.choice).toBe("declined");
      await expect(host.runtime.confirmCheckIn(declined.id)).rejects.toThrow();
      expect(host.snapshot.meetings?.[declined.id].arrivedAt).toBeUndefined();

      await host.runtime.publishStatus("Before");
      const [status] = host.snapshot.statuses;
      await guest.runtime.poll();
      expect(guest.snapshot.statuses[0]).toMatchObject({ id: status.id, text: "Before" });
      await sendSealed(guest.snapshot, guest.token, toHost, {
        kind: "ctrl", op: "status-revision", id: crypto.randomUUID(),
        data: { statusId: status.id, deleted: true, revision: 1, until: status.until },
      });
      await host.runtime.poll();
      expect(host.snapshot.statuses.find((item) => item.id === status.id && item.fromMailbox === host.identity.mailboxId))
        .toMatchObject({ text: "Before" });
      await host.runtime.publishStatus("Edited", undefined, status.id);
      await guest.runtime.poll();
      expect(guest.snapshot.statuses[0]).toMatchObject({ id: status.id, text: "Edited", until: status.until, revision: 1 });
      await host.runtime.deleteStatus(status.id);
      await guest.runtime.poll();
      expect(guest.snapshot.statuses[0]).toMatchObject({ deleted: true, revision: 2 });
      await sendSealed(host.snapshot, host.token, toGuest, {
        kind: "ctrl", op: "status-revision", id: crypto.randomUUID(),
        data: { statusId: status.id, text: "Out of order", revision: 3, until: status.until },
      });
      await guest.runtime.poll();
      expect(guest.snapshot.statuses[0].deleted).toBe(true);
      expect(guest.snapshot.statuses[0].text).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 30_000);
});

describe.skipIf(!androidRelay)("web and Android protocol interoperability", () => {
  it("exchanges meeting revisions and Android status changes over a local relay", async () => {
    expect(androidRelay).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    vi.stubEnv("VITE_RELAY_BASE", androidRelay!);
    try {
      const hostIdentity = identityFromSeed("Interop Web", new Uint8Array(16).fill(31));
      const androidIdentity = identityFromSeed("Interop Android", new Uint8Array(16).fill(43));
      const host = await testDevice("Interop Web", hostIdentity);
      upsertPeer(host.snapshot, { ...peerFromCode(bleepCode(androidIdentity)), accepted: true });
      await vi.waitFor(async () => { expect(await api.prekey(androidIdentity.mailboxId, host.token)).toBeTruthy(); },
        { timeout: 120_000, interval: 750 });

      const start = Date.now() + 14 * 60_000;
      const draft = { guest: androidIdentity.mailboxId, title: "Interop meeting", description: "",
        start, end: start + 30 * 60_000, zone: "Africa/Johannesburg", media: "audio" as const };
      await host.runtime.scheduleMeeting(draft);
      const [id] = Object.keys(host.snapshot.meetings!);
      const androidStatus = () => host.snapshot.statuses.find((item) => item.fromMailbox === androidIdentity.mailboxId);
      const pollUntil = (assertion: () => void) => vi.waitFor(async () => {
        await host.runtime.poll();
        assertion();
      }, { timeout: 25_000, interval: 350 });
      await pollUntil(() => {
        expect(host.snapshot.meetings?.[id].response?.choice).toBe("tentative");
        expect(androidStatus()?.text).toBe("Android initial");
      });
      await host.runtime.scheduleMeeting({ ...draft, title: "Interop rescheduled" }, id);
      await pollUntil(() => expect(androidStatus()).toMatchObject({ revision: 1, text: "Android edited" }));
      await host.runtime.scheduleMeeting(draft, id, true);
      await pollUntil(() => expect(androidStatus()).toMatchObject({ revision: 2, deleted: true }));
      let androidPlanId = "";
      await pollUntil(() => {
        const plan = Object.values(host.snapshot.meetings ?? {}).find((meeting) => meeting.host === androidIdentity.mailboxId);
        expect(plan).toMatchObject({ title: "Android plan", revision: 0 });
        expect(JSON.stringify(plan)).not.toContain("android-source-id");
        androidPlanId = plan!.id;
      });
      await host.runtime.respondToMeeting(androidPlanId, "tentative");
      await pollUntil(() => expect(host.snapshot.meetings?.[androidPlanId]).toMatchObject({ title: "Android rescheduled", revision: 1 }));
      expect(host.snapshot.meetings?.[androidPlanId].response).toBeUndefined();
      await host.runtime.respondToMeeting(androidPlanId, "accepted");
      await pollUntil(() => expect(host.snapshot.meetings?.[androidPlanId].cancelled).toBe(true));

      const deadline = Date.now() + 60_000;
      await host.runtime.scheduleMeeting({ ...draft, title: "Interop check-in", checkIn: true, start: deadline, end: deadline + 1 });
      const checkIn = Object.values(host.snapshot.meetings!).find((item) => item.checkIn)!;
      await pollUntil(() => expect(host.snapshot.meetings?.[checkIn.id].response?.choice).toBe("accepted"));
      await host.runtime.confirmCheckIn(checkIn.id);
      await pollUntil(() => expect(host.snapshot.meetings?.[checkIn.id].response?.choice).toBe("accepted"));
      await host.runtime.scheduleMeeting({ ...draft, title: "Interop decline", checkIn: true, start: deadline, end: deadline + 1 });
      const declined = Object.values(host.snapshot.meetings!).find((item) => item.title === "Interop decline")!;
      await pollUntil(() => expect(host.snapshot.meetings?.[declined.id].response?.choice).toBe("declined"));
      await expect(host.runtime.confirmCheckIn(declined.id)).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 210_000);
});
