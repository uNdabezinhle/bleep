import { useEffect, useState } from "react";
import { dmThreadId } from "../session/session";
import type { Runtime } from "../runtime";
import type { BleepMeeting, Message } from "../types";

const pad = (value: number) => String(value).padStart(2, "0");
const localDate = (day: Date) => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
const inputTime = (value: number) => {
  const date = new Date(value);
  return `${localDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const move = (day: Date, days: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, 12);
const weekStart = (day: Date) => move(day, -((day.getDay() + 6) % 7));
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function BleepCalendar({ runtime, source, onSourceUsed, onOpenSource, checkInGuest, onCheckInOpened, targetId, onTargetOpened }: {
  targetId?: string; onTargetOpened: () => void;
  checkInGuest?: string; onCheckInOpened: () => void;
  runtime: Runtime; source?: Pick<Message, "id" | "threadId">; onSourceUsed: () => void; onOpenSource: (message: Message) => void;
}) {
  const snap = runtime.snap!;
  const [focusId, setFocusId] = useState<string>();
  const [day, setDay] = useState(() => new Date());
  const [workWeek, setWorkWeek] = useState(true);
  const [editing, setEditing] = useState<BleepMeeting | null>(null);
  const [checkIn, setCheckIn] = useState(false);
  const [composer, setComposer] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [plan, setPlan] = useState<Pick<Message, "id" | "threadId">>();
  const [guest, setGuest] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [media, setMedia] = useState<"audio" | "video">("audio");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const contacts = Object.values(snap.peers).filter((peer) => peer.accepted && !peer.blocked && !snap.blocked.includes(peer.mailboxId));
  const excerpt = plan && snap.messages[plan.threadId]?.find((message) => message.id === plan.id && !message.deleted)?.text;
  const monday = weekStart(day);
  const days = Array.from({ length: workWeek ? 5 : 7 }, (_, index) => move(monday, index));
  const meetings = Object.values(snap.meetings ?? {}).filter((meeting) => !meeting.cancelled).sort((a, b) => a.start - b.start);
  const time = (value: number) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  useEffect(() => {
    if (!targetId) return;
    const target = snap.meetings?.[targetId];
    onTargetOpened();
    if (!target || target.cancelled) return;
    const date = new Date(target.start);
    setDay(date);
    if ([0, 6].includes(date.getDay())) setWorkWeek(false);
    setFocusId(targetId);
  }, [targetId]);
  useEffect(() => {
    if (!focusId) return;
    const details = document.getElementById(`calendar-event-${focusId}`);
    if (details instanceof HTMLDetailsElement) {
      details.open = true;
      details.querySelector("summary")?.focus({ preventScroll: true });
      details.scrollIntoView({ block: "nearest" });
    }
    setFocusId(undefined);
  }, [focusId]);
  function compose(event?: BleepMeeting) {
    setCheckIn(false);
    setPlan(undefined);
    setEditing(event ?? null);
    setTitle(event?.title ?? ""); setDescription(event?.description ?? ""); setGuest(event?.guest ?? "");
    const first = Date.now() + 30 * 60_000;
    setStart(inputTime(event?.start ?? first)); setEnd(inputTime(event?.end ?? first + 30 * 60_000));
    setMedia(event?.media ?? "audio"); setNotice(""); setComposer(true);
  }
  function composeCheckIn(contact: string, title = "Check-in", deadline = Date.now() + 60 * 60_000) {
    compose();
    setCheckIn(true);
    setGuest(contact);
    setTitle(title);
    setStart(inputTime(deadline));
  }
  useEffect(() => {
    if (!checkInGuest) return;
    composeCheckIn(checkInGuest);
    onCheckInOpened();
  }, [checkInGuest]);
  useEffect(() => {
    if (!source) return;
    onSourceUsed();
    const contact = snap.peers[snap.threads[source.threadId]?.peerMailboxId ?? ""];
    if (!contact?.accepted || contact.blocked || snap.blocked.includes(contact.mailboxId)) return;
    compose();
    setPlan(source);
    setTitle("Plan with " + contact.displayName.slice(0, 90));
    setGuest(contact.mailboxId);
  }, [source]);
  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setNotice("");
    try { await work(); }
    catch (error) { setNotice((error as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="pane bleep-calendar">
    <header className="pane-heading"><h1 className="pane-title">BleepCalendar</h1>
      <button className="ghost top-action compose-action" onClick={() => compose()}>+ Schedule meeting</button>
    </header>
    <div className="calendar-tools">
      <button className="ghost top-action" onClick={() => setDay(move(day, -7))} aria-label="Previous week">‹</button>
      <button className="ghost top-action" onClick={() => setDay(new Date())}>Today</button>
      <button className="ghost top-action" onClick={() => setDay(move(day, 7))} aria-label="Next week">›</button>
      <label>Date <input type="date" value={localDate(day)} onChange={(e) => {
        if (e.target.value) setDay(new Date(e.target.value + "T12:00:00"));
      }} /></label>
      <label>View <select value={workWeek ? "work" : "week"} onChange={(e) => setWorkWeek(e.target.value === "work")}>
        <option value="work">Work week</option><option value="week">Week</option>
      </select></label>
    </div>
    {notice && <p role="status" className="note">{notice}</p>}
    {composer && <form className="update-section community-form" onSubmit={(e) => {
      e.preventDefault();
      void act(async () => {
        await runtime.scheduleMeeting({ guest, title: title.trim(), description: description.trim(),
          start: Date.parse(start), end: checkIn ? Date.parse(start) + 1 : Date.parse(end), zone: zone(), media,
          checkIn: checkIn || undefined }, editing?.id, false, plan?.id);
        setPlan(undefined); setComposer(false); setDay(new Date(start));
        if ([0, 6].includes(new Date(start).getDay())) setWorkWeek(false);
        setNotice(checkIn ? "Check-in sent to Bleep. Waiting for your contact to confirm." : "Meeting invitation sent.");
      });
    }}>
      <h2>{checkIn ? "Check in by..." : editing ? "Edit BleepMeet" : "New BleepMeet"}</h2>
      <label>Title <input required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      {excerpt && <button type="button" className="ghost" onClick={() => setDescription(excerpt.slice(0, 1000))}>Use message in description</button>}
      <label>Description <textarea maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <label>Invite one Bleep contact <select required disabled={!!editing || !!plan} value={guest} onChange={(e) => setGuest(e.target.value)}>
        <option value="">Select a contact</option>{contacts.map((contact) => <option key={contact.mailboxId} value={contact.mailboxId}>{contact.displayName}</option>)}
      </select></label>
      <div className="calendar-tools">
        <label>{checkIn ? "Check-in deadline" : "Starts"} <input required type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        {!checkIn && <><label>Ends <input required type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        <label>Call type <select value={media} onChange={(e) => setMedia(e.target.value === "video" ? "video" : "audio")}>
          <option value="audio">Voice</option><option value="video">Video</option>
        </select></label></>}
      </div>
      {checkIn && <p className="note">Missed check-ins appear when your contact opens Bleep. Send your arrival while connected.</p>}
      <p className="note">Times shown in {zone()}.</p>
      <button className="primary" disabled={busy || !guest}>{checkIn ? "Send check-in" : "Send invitation"}</button>
      <button type="button" className="ghost top-action" disabled={busy} onClick={() => { setPlan(undefined); setComposer(false); }}>Close</button>
    </form>}
    <div className="calendar-week" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
      {days.map((date) => {
        const dateKey = localDate(date);
        const events = meetings.filter((event) => localDate(new Date(event.start)) === dateKey);
        return <section key={dateKey} className="calendar-day">
          <h2>{date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</h2>
          {!events.length && <p className="note calendar-empty">No meetings</p>}
          {events.map((event) => {
            const owned = event.host === snap.identity.mailboxId;
            const peer = snap.peers[owned ? event.guest : event.host];
            const sourceId = owned ? snap.planSources?.[event.id] : undefined;
            const original = sourceId ? snap.messages[dmThreadId(snap.identity.mailboxId, event.guest)]?.find((message) => message.id === sourceId && !message.deleted) : undefined;
            return <details className="calendar-event" id={`calendar-event-${event.id}`} key={event.id}>
              <summary><strong>{event.title}</strong><br /><span>{time(event.start)}{!event.checkIn && `–${time(event.end)}`}</span></summary>
              {event.description && <p>{event.description}</p>}
              {original && <button className="ghost top-action" onClick={() => onOpenSource(original)}>Open original message</button>}
              {peer && <p>{peer.displayName}</p>}
              {event.checkIn ? <>
                <p className="note">{event.arrivedAt ? (event.response?.choice === "accepted" ? "Arrival acknowledged" : owned ? "Arrival sent to Bleep" : "Arrival received") :
                  event.response?.choice === "declined" ? (owned ? "Contact declined" : "You declined this check-in") : event.start <= Date.now() ? "Deadline passed" :
                  event.response?.choice === "accepted" ? "Contact confirmed" : owned ? "Waiting for contact to confirm" : "Waiting for arrival"}</p>
                {owned && !event.arrivedAt && event.response?.choice !== "declined" && <button className="primary" disabled={busy} onClick={() => void act(() => runtime.confirmCheckIn(event.id))}>I'm here</button>}
                {owned && !event.arrivedAt && <button className="ghost top-action" disabled={busy} onClick={() => {
                  if (window.confirm("Cancel this check-in?")) void act(() => runtime.scheduleMeeting(event, event.id, true));
                }}>Cancel check-in</button>}
                {!owned && peer && !event.response && <button className="ghost top-action" disabled={busy}
                  onClick={() => void act(() => runtime.respondToMeeting(event.id, "accepted"))}>{event.arrivedAt ? "Acknowledge arrival" : "Confirm check-in"}</button>}
                {!owned && peer && !event.arrivedAt && event.response?.choice !== "declined" && <button className="ghost top-action" disabled={busy}
                  onClick={() => void act(() => runtime.respondToMeeting(event.id, "declined"))}>
                  {event.response?.choice === "accepted" ? "Stop monitoring" : "Decline"}
                </button>}
              </> : <>
              <p className="note">{event.response?.choice === "accepted" ? "Accepted" : event.response?.choice === "declined" ? "Declined" : event.response?.choice === "tentative" ? "Tentative" : "Awaiting response"}</p>
              {!owned && peer && (["accepted", "tentative", "declined"] as const).map((choice) => <button key={choice} className="ghost top-action"
                disabled={busy || event.end <= Date.now() || event.response?.choice === choice}
                onClick={() => void act(async () => { await runtime.respondToMeeting(event.id, choice); setNotice("Response sent."); })}>
                {choice === "accepted" ? "Accept" : choice === "tentative" ? "Tentative" : "Decline"}
              </button>)}
              {peer && event.response?.choice !== "declined" && <button className="ghost top-action" disabled={busy} onClick={() => void act(async () => {
                if (Date.now() < event.start || Date.now() >= event.end) { setNotice("Join during the scheduled time."); return; }
                await runtime.startCall(peer, event.media);
              })}>Join call</button>}
              {owned && <><button className="ghost top-action" onClick={() => compose(event)}>Edit</button>
                <button className="ghost top-action" disabled={busy} onClick={() => {
                  if (window.confirm("Cancel this meeting for both participants?")) void act(async () => {
                    await runtime.scheduleMeeting(event, event.id, true); setNotice("Meeting cancelled.");
                  });
                }}>Cancel meeting</button></>}
              {owned && peer && <button className="ghost top-action" onClick={() =>
                composeCheckIn(peer.mailboxId, ("Check-in for " + event.title).slice(0, 100), Math.max(event.start, Date.now() + 60 * 60_000))
              }>Add check-in</button>}
              </>}
            </details>;
          })}
        </section>;
      })}
    </div>
  </div>;
}
