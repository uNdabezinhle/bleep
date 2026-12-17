import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { api } from "../net/api";
import { rt } from "./instance";
import { disappearAction, disappearPhrase, muteAction, replySnippet } from "../chat/prefs";
import { clockOfMinutes, minutesOfClock, tally } from "../special/features";
import { unlockAlert } from "../special/alertSound";
import { bleepCode, formatShortId, freshRecoverySeed, freshX } from "../protocol/keys";
import { b64e } from "../protocol/bytes";
import { canUseRecoveryPasskey, makeVaultRecoveryKey, RECOVERY_KEY_KIND, type VaultBackup } from "../protocol/vaultBackup";
import { pairSafety } from "../session/session";
import { navigate } from "../site/router";
import { profileName } from "../store/vault";
import { GuardianReport } from "./Guardian";
import { SlideTabs } from "./SlideTabs";
import { guardianPause, type Hit } from "../guardian/engine";
import type { Message, Peer, Thread } from "../types";

import { BleepLive } from "./BleepLive";
import { BleepLogo } from "./BleepLogo";
import { EmojiComposer, EmojiPicker } from "./EmojiPicker";
import { Dialler } from "./Dialler";

import { Communities } from "./Communities";
import { BleepCalendar } from "./Calendar";
import { Marketplace } from "./Marketplace";
import { BleepGames } from "./Games";

type Tab = "chats" | "calls" | "requests" | "updates" | "communities" | "guardian" | "calendar" | "marketplace" | "live" | "games" | "you";
const YOU_SLIDES = ["Profile", "Account", "Lock", "Export", "About", "Danger"] as const;
type Gate = "boot" | "setup" | "lock" | "app";

function Icon({ d }: { d: string | readonly string[] }) {
  const paths = Array.isArray(d) ? d : [d];
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      {paths.map((p, i) => (
        <path key={i} d={p} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

const ICON = {
  back: "M15 6l-6 6 6 6",
  clip: "M21.4 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M19 11a7 7 0 0 1-14 0 M12 18v3",
  stop: "M7 7h10v10H7z",
  eye: "M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  send: "M22 2L11 13 M22 2l-7 20-4-9-9-4 20-7",
  check: "M5 12l5 5L20 7",
  checks: ["M2 12l5 5L17 7", "M7 12l5 5L22 7"],
  clock: "M12 8v5l3 2 M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  alert: "M12 8v5 M12 16h.01 M12 3l9 16H3z",
  trash: "M4 7h16 M9 7V5h6v2 M7 7l1 13h8l1-13",
  phone: "M6 4h4l2 4-3 2a12 12 0 0 0 5 5l2-3 4 2v4a2 2 0 0 1-2 2A16 16 0 0 1 4 6a2 2 0 0 1 2-2z",
  video: "M4 7h10v10H4z M14 10l6-3v10l-6-3z",
} as const;

function inList(t: Thread, mode: "chats" | "chambers" | "groups"): boolean {
  if (mode === "chambers") return t.kind === "chamber";
  if (mode === "groups") return t.kind === "group" && !t.archived;
  return t.kind !== "chamber" && t.kind !== "group" && !t.archived;
}

function Face({ id, letter, ember }: { id?: string; letter: string; ember?: boolean }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!id) return;
    let dead = false;
    let revoke = "";
    void rt.vault.getAttachment(id).then((att) => {
      if (!att || dead) return;
      revoke = URL.createObjectURL(new Blob([att.bytes.slice().buffer], { type: att.mime || "image/jpeg" }));
      setUrl(revoke);
    });
    return () => {
      dead = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [id]);
  return (
    <div className={"avatar" + (ember ? " ember" : "")}>
      {url ? <img src={url} alt="" /> : (letter[0] || "?").toUpperCase()}
    </div>
  );
}

async function readMedia(file: File, maxEdge: number): Promise<FileBits> {
  if (file.type.startsWith("image/")) {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not read that photo.");
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.82));
    if (!blob) throw new Error("Could not read that photo.");
    return { name: "photo.jpg", mime: "image/jpeg", bytes: new Uint8Array(await blob.arrayBuffer()) };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > 512 * 1024) throw new Error("Keep files under 512 KB.");
  return { name: file.name || "file", mime: file.type || "application/octet-stream", bytes };
}

function Receipt({ status }: { status?: Message["status"] }) {
  if (status === "read") return <span className="tick read" role="img" aria-label="Read"><Icon d={ICON.checks} /></span>;
  if (status === "delivered") return <span className="tick" role="img" aria-label="Delivered"><Icon d={ICON.checks} /></span>;
  if (status === "sent") return <span className="tick" role="img" aria-label="Sent"><Icon d={ICON.check} /></span>;
  if (status === "queued") return <span className="tick" role="img" aria-label="Queued"><Icon d={ICON.clock} /></span>;
  if (status === "failed") return <span className="tick bad" role="img" aria-label="Not sent"><Icon d={ICON.alert} /></span>;
  return null;
}

export function App({ path = "/app" }: { path?: string }) {
  const [, setTick] = useState(0);
  const bump = () => setTick((x) => x + 1);
  const [gate, setGate] = useState<Gate>("boot");
  const [signInMailbox, setSignInMailbox] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => {
    const query = new URLSearchParams(location.search);
    return query.has("community") ? "communities" : query.has("channel") ? "updates" : "chats";
  });
  const [listMode, setListMode] = useState<"chats" | "chambers" | "groups">("chats");
  const [starsOnly, setStarsOnly] = useState(false);
  const [leaveId, setLeaveId] = useState<string | null>(null);
  const [calendarTarget, setCalendarTarget] = useState<string>();
  const [checkInGuest, setCheckInGuest] = useState<string>();
  const [planSource, setPlanSource] = useState<Pick<Message, "id" | "threadId">>();
  const [jumpTo, setJumpTo] = useState<string>();
  const [threadId, setThreadId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [find, setFind] = useState("");
  const [groupOpen, setGroupOpen] = useState(false);
  const [hits, setHits] = useState<{ hits: Hit[]; text: string; files: FileBits[]; thread: Thread; viewOnce: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [youSlide, setYouSlide] = useState(0);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 840);
  const [meetingReminder, setMeetingReminder] = useState<{ id: string; revision: number } | null>(null);

  useEffect(() => {
    if (gate !== "app" || rt.locked) { setCalendarTarget(undefined); setCheckInGuest(undefined); setPlanSource(undefined); setJumpTo(undefined); }
  }, [gate, rt.locked]);
  useEffect(() => {
    if (gate !== "app" || rt.locked || path !== "/app") { setMeetingReminder(null); return; }
    const check = () => {
      if (document.visibilityState !== "visible") return;
      setMeetingReminder((current) => {
        const reminder = rt.nextMeetingReminder(current);
        if (reminder?.id === current?.id && reminder?.revision === current?.revision) return current;
        return reminder ? { id: reminder.id, revision: reminder.revision } : null;
      });
    };
    check();
    const timer = window.setInterval(check, 15_000);
    document.addEventListener("visibilitychange", check);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [gate, path, rt.locked, rt.token]);

  useEffect(() => {
    rt.onChange = bump;
    let dead = false;
    void rt.boot().then((next) => {
      if (dead) return;
      setGate((cur) => (cur === "app" ? cur : next));
    });
    const on = () => setNarrow(window.innerWidth < 840);
    window.addEventListener("resize", on);
    const act = () => {
      rt.touch();
      unlockAlert();
    };
    window.addEventListener("pointerdown", act);
    window.addEventListener("keydown", act);
    return () => {
      dead = true;
      window.removeEventListener("resize", on);
      window.removeEventListener("pointerdown", act);
      window.removeEventListener("keydown", act);
    };
  }, []);

  if (path === "/live" || path.startsWith("/live/")) {
    return <BleepLive id={path.split("/")[2]} token={gate === "app" && !rt.locked ? rt.token ?? undefined : undefined} />;
  }
  const resetToken = new URLSearchParams(location.search).get("reset");
  const confirmToken = new URLSearchParams(location.search).get("confirm");
  if (path === "/register" || path === "/signin" || resetToken || confirmToken) {
    if (gate === "boot") return <div className="screen"><div className="card">Opening vault…</div></div>;
    const openApp = () => {
      const params = new URLSearchParams(location.search);
      params.delete("reset");
      params.delete("confirm");
      const q = params.toString();
      const liveId = params.get("live");
      navigate(liveId && /^[a-f0-9]{32}$/.test(liveId) ? "/live/" + liveId : q ? `/app?${q}` : "/app");
      setSignInMailbox(null);
      setGate("app");
    };
    if (signInMailbox) {
      return <Lock
        expectedMailbox={signInMailbox}
        onDone={openApp}
        onErased={() => { setSignInMailbox(null); setGate("setup"); }}
        onBack={() => { setSignInMailbox(null); setErr(""); }}
        setErr={setErr}
        err={err}
      />;
    }
    return (
      <RegisterFlow
        hasVault={gate !== "setup"}
        startMode={resetToken ? "reset" : path === "/signin" ? "signin" : "create"}
        resetToken={resetToken}
        confirmToken={confirmToken}
        onUnlock={setSignInMailbox}
        onDone={openApp}
      />
    );
  }
  if (gate === "boot") return <div className="screen"><div className="card">Opening vault…</div></div>;
  if (gate === "setup") return <Setup err={err} />;
  if (gate === "lock" || rt.locked) return <Lock onDone={() => setGate("app")} onErased={() => setGate("setup")} setErr={setErr} err={err} />;

  const snap = rt.snap!;
  const reminder = meetingReminder ? snap.meetings?.[meetingReminder.id] : undefined;
  function acknowledgeReminder() {
    if (!meetingReminder) return;
    rt.acknowledgeMeetingReminder(meetingReminder.id, meetingReminder.revision);
    const next = rt.nextMeetingReminder();
    setMeetingReminder(next ? { id: next.id, revision: next.revision } : null);
  }
  const q = find.trim().toLowerCase();
  const threads = Object.values(snap.threads)
    .filter((t) => inList(t, listMode))
    .filter((t) => {
      if (!q || listMode === "chambers") return true;
      if (t.title.toLowerCase().includes(q)) return true;
      return (snap.messages[t.id] ?? []).some((m) => !m.deleted && m.text.toLowerCase().includes(q));
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastAt - a.lastAt);
  const thread = threadId ? snap.threads[threadId] : undefined;
  const starredMsgs = Object.entries(snap.messages).flatMap(([id, list]) => {
    if (id.startsWith("ch:") || snap.threads[id]?.kind === "chamber") return [];
    return list.filter((m) => m.starred && !m.deleted);
  }).sort((a, b) => b.at - a.at);
  const showList = tab === "chats" && !(narrow && thread);
  const showMain = !(narrow && tab === "chats" && !thread);
  const frame =
    "workspace" +
    (tab === "chats" ? "" : " no-list") +
    (narrow && tab === "chats" && thread ? " show-thread" : "") +
    (narrow && tab === "chats" && !thread ? " show-list" : "");

  return (
    <div className="app" onPointerDown={() => rt.touch()}>
      {rt.notice?.kind === "region" && (
        <div className="banner">{rt.notice.text} Nothing is being sent.</div>
      )}
      {reminder && reminder.revision === meetingReminder?.revision && !reminder.cancelled &&
        reminder.response?.choice !== "declined" && (reminder.checkIn ? !reminder.arrivedAt : reminder.end > Date.now()) && (
          <div className="meeting-reminder" role="status">
            <span>{reminder.checkIn ? "Check-in deadline passed. No arrival received." : "Upcoming BleepMeet"}</span>
            <button className="ghost top-action" onClick={() => { setCalendarTarget(reminder.id); setTab("calendar"); acknowledgeReminder(); }}>{reminder.checkIn ? "View check-in" : "View meeting"}</button>
            <button className="ghost top-action" onClick={acknowledgeReminder}>Dismiss</button>
          </div>
      )}
      <div className={frame}>
        <nav className="dock" aria-label="Main navigation">
          {([
            ["chats", "Chats", "M5 6h14v10H8l-3 3z"],
            ["updates", "Updates", "M4 12h4l3-7 3 14 3-7h3"],
            ["communities", "Communities", "M4 5h7v6H4z M13 5h7v6h-7z M4 13h7v6H4z M13 13h7v6h-7z"],
            ["calls", "Calls", ICON.phone],
            ["you", "You", "M12 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M6 19c1.5-3 10.5-3 12 0"],
          ] as const).map(([id, label, d]) => {
            const active = tab === id || (id === "chats" && tab === "requests") || (id === "you" && ["guardian", "marketplace", "live", "games"].includes(tab)) || (id === "calls" && tab === "calendar");
            return <button key={id} className={active ? "on" : ""} aria-current={active ? "page" : undefined} onClick={() => { setTab(id); if (id !== "chats") setThreadId(null); void rt.poll(); }}>
              <span className="dock-mark"><Icon d={d} />
                {id === "chats" && snap.requests.length > 0 && <span className="count" aria-label={`${snap.requests.length} requests`}>{snap.requests.length}</span>}
              </span>
              {label}
            </button>;
          })}
        </nav>
        {showList && (
          <aside className="col-list">
            <header className="list-head">
              <div className="grow">
                <a className="wordmark" href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}><BleepLogo /></a>
                <div className={rt.regionOk ? "region" : "region bad"}>{rt.regionOk ? "ZA-JHB" : snap.settings.region}</div>
              </div>
              <button className="iconbtn" aria-label="Lock" onClick={() => rt.lockNow()}>
                <Icon d="M8 11V8a4 4 0 0 1 8 0v3 M7 11h10v8H7z" />
              </button>
              <button className="ghost top-action" onClick={() => setTab("requests")}>Requests{snap.requests.length > 0 ? ` · ${snap.requests.length}` : ""}</button>
              <button className="ghost top-action compose-action" onClick={() => setAddOpen(true)}>+ New chat</button>
            </header>
            <div className="seg" role="group" aria-label="Chat filters">
              <button aria-pressed={listMode === "chats" && !starsOnly} className={listMode === "chats" && !starsOnly ? "on" : ""} onClick={() => { setListMode("chats"); setStarsOnly(false); setThreadId(null); }}>Chats</button>
              <button aria-pressed={listMode === "chambers" && !starsOnly} className={listMode === "chambers" && !starsOnly ? "on" : ""} onClick={() => { setListMode("chambers"); setStarsOnly(false); setThreadId(null); }}>Chambers</button>
              <button aria-pressed={listMode === "groups" && !starsOnly} className={listMode === "groups" && !starsOnly ? "on" : ""} onClick={() => { setListMode("groups"); setStarsOnly(false); setThreadId(null); }}>Groups</button>
              <button aria-pressed={starsOnly} className={starsOnly ? "on" : ""} onClick={() => setStarsOnly((v) => !v)}>Starred</button>
            </div>
            {listMode !== "chambers" && (
              <input
                className="find"
                value={find}
                placeholder="Search this device"
                aria-label="Search this device"
                onChange={(e) => setFind(e.target.value)}
              />
            )}
            {starsOnly ? <div className="list">
              {starredMsgs.length === 0 && <div className="empty">No starred messages on this device.</div>}
              {starredMsgs.map((m) => (
                <button key={m.id} className="row" onClick={() => { setStarsOnly(false); setThreadId(m.threadId); }}>
                  <div className="meta">
                    <div className="name">{snap.threads[m.threadId]?.title || "Chat"}</div>
                    <div className="preview">{m.kind === "poll" ? m.poll?.question || m.text : m.text}</div>
                  </div>
                </button>
              ))}
            </div> : <div className="list">
              {threads.length === 0 && (
                <div className="empty">
                  {q
                    ? "No messages on this device match."
                    : listMode === "chambers"
                    ? "No Chambers. A Chamber is a fresh ID, its own lock, and a burn date."
                    : listMode === "groups"
                    ? "No groups. A group stays small, and each person joins on purpose."
                    : "No threads yet. Add someone by Bleep code. First contact is a request."}
                  {listMode === "groups" && !q && (
                    <div><button type="button" className="ghost" onClick={() => setGroupOpen(true)}>New group</button></div>
                  )}
                </div>
              )}
              {threads.map((t) => (
                <div key={t.id}>
                  <button className={"row" + (threadId === t.id ? " on" : "")} onClick={() => setThreadId(t.id)}>
                    <Face id={t.kind === "dm" ? snap.peers[t.peerMailboxId || ""]?.avatarId : undefined} letter={t.title} ember={t.kind === "chamber"} />
                    <div className="meta">
                      <div className="name">{t.title}</div>
                      <div className="preview">{t.lockedStub ? "Chamber active · locked" : t.lastPreview || " "}</div>
                    </div>
                    <div>
                      <div className="when">{fmtTime(t.lastAt)}</div>
                      {t.unread > 0 && <div className="badge">{t.unread}</div>}
                    </div>
                  </button>
                  {listMode === "groups" && t.groupId && (
                    <button type="button" className="ghost" onClick={() => setLeaveId(t.groupId || null)}>Leave group</button>
                  )}
                </div>
              ))}
            </div>}
          </aside>
        )}
        {showMain && (
          <main className="col-main" key={tab}>
            {tab === "chats" && (thread ? (
              <ThreadView
                thread={thread}
                jumpTo={jumpTo}
                onJumpUsed={() => setJumpTo(undefined)}
                onCheckIn={(guest) => { setCheckInGuest(guest); setTab("calendar"); }}
                onPlan={({ id, threadId }) => { setPlanSource({ id, threadId }); setTab("calendar"); }}
                onBack={() => setThreadId(null)}
                onGuardian={(h, text, files, viewOnce) => setHits({ hits: h, text, files, thread, viewOnce })}
              />
            ) : (
              <MeCard />
            ))}
            {tab === "calls" && rt.token && <Dialler key={rt.token} runtime={rt} token={rt.token} onSchedule={() => setTab("calendar")} />}
            {tab === "calendar" && <BleepCalendar runtime={rt} targetId={calendarTarget} onTargetOpened={() => setCalendarTarget(undefined)} checkInGuest={checkInGuest} onCheckInOpened={() => setCheckInGuest(undefined)} source={planSource} onSourceUsed={() => setPlanSource(undefined)} onOpenSource={(message) => {
              setJumpTo(message.id); setThreadId(message.threadId); setListMode("chats"); setTab("chats");
            }} />}
            {tab === "live" && rt.token && <BleepLive token={rt.token} embedded />}
            {tab === "marketplace" && rt.token && <Marketplace token={rt.token} />}
            {tab === "games" && <BleepGames />}
            {tab === "communities" && rt.token && <Communities token={rt.token} name={snap.identity.displayName} />}
            {tab === "requests" && (
              <div className="pane">
                <h1 className="pane-title">Requests</h1>
                <button className="ghost top-action" onClick={() => setTab("chats")}>Back to chats</button>
                <Requests
                  onAccepted={(id) => { setTab("chats"); setListMode("chats"); setThreadId(id); }}
                  onJoined={(id) => { setTab("chats"); setListMode("groups"); setThreadId(id); }}
                />
              </div>
            )}
            {tab === "updates" && <div className="pane updates-pane">
              <h1 className="pane-title">Updates</h1>
              <section className="update-section"><h2>Status</h2><StatusPane /></section>
              <section className="update-section"><h2>Discover channels</h2><ChannelsPane /></section>
            </div>}
            {tab === "guardian" && (
              <div className="pane you">
                <h1 className="pane-title">Guardian</h1>
                <button className="ghost top-action" onClick={() => setTab("you")}>Back to You</button>
                <GuardianReport
                  onChats={() => setTab("chats")}
                  onJump={(id) => {
                    const slide = id === "lock-timer" ? 2 : id === "erase-device" ? 5 : 1;
                    setYouSlide(slide);
                    setTab("you");
                    window.setTimeout(() => {
                      document.getElementById(id)?.scrollIntoView({ block: "start" });
                      if (id === "lock-timer") document.querySelector<HTMLSelectElement>("#lock-timer select")?.focus();
                    }, 320);
                  }}
                />
              </div>
            )}
            {tab === "you" && (
              <div className="pane you">
                <h1 className="pane-title">You</h1>
                <div className="calendar-tools" aria-label="Bleep tools">
                  <button className="ghost top-action" onClick={() => setTab("calendar")}>Calendar</button>
                  <button className="ghost top-action" onClick={() => setTab("marketplace")}>Marketplace</button>
                  <button className="ghost top-action" onClick={() => setTab("live")}>BleepLive</button>
                  <button className="ghost top-action" onClick={() => setTab("games")}>Games</button>
                  <button className="ghost top-action" onClick={() => setTab("guardian")}>Guardian</button>
                </div>
                <SettingsPane slide={youSlide} onSlide={setYouSlide} onErased={() => setGate("setup")} />
              </div>
            )}
          </main>
        )}
      </div>
      {addOpen && (
        <AddPerson
          onClose={() => setAddOpen(false)}
          onGroup={() => { setAddOpen(false); setGroupOpen(true); }}
          onSent={(id) => { setAddOpen(false); setTab("chats"); setListMode("chats"); setThreadId(id); }}
        />
      )}
      {groupOpen && (
        <NewGroup
          onClose={() => setGroupOpen(false)}
          onCreated={(id) => { setTab("chats"); setListMode("groups"); setThreadId(id); }}
        />
      )}
      {leaveId && (
        <div className="sheet" onClick={() => setLeaveId(null)}>
          <div className="panel" onClick={(e) => e.stopPropagation()}>
            <h3>Leave group</h3>
            <p>Leave this group? People already in it keep their copy.</p>
            <div className="actions">
              <button
                className="danger"
                onClick={() => {
                  const id = leaveId;
                  void rt.leaveGroup(id).then(() => {
                    setLeaveId(null);
                    if (threadId === "g:" + id) setThreadId(null);
                  }).catch((e: Error) => alert(e.message));
                }}
              >
                Leave group
              </button>
              <button onClick={() => setLeaveId(null)}>Stay</button>
            </div>
          </div>
        </div>
      )}
      {rt.call.phase !== "idle" && <CallOverlay />}
      {hits && (
        <GuardianSheet
          hits={hits.hits}
          peerName={hits.thread.title}
          verified={Boolean(hits.thread.peerMailboxId && snap.peers[hits.thread.peerMailboxId]?.verified)}
          onCancel={() => setHits(null)}
          onRemove={() => setHits(null)}
          onSendAnyway={async (strip) => {
            await rt.commitSend(hits.thread, hits.text, hits.files, strip, hits.viewOnce);
            setHits(null);
          }}
        />
      )}
    </div>
  );
}

const FEATURES: [string, string][] = [
  ["A key on this device", "The key is made on this device. Email is the login. A new device cannot open an existing mailbox."],
  ["Sealed envelopes", "Transport mail expires. A sealed copy of history stays for this account until unlink. The relay has no transcript and no sender column."],
  ["Requests, not an open inbox", "A new Bleep code arrives as a request. You accept before a thread opens."],
  ["Safety numbers", "Compare them in person. A key change blocks sending until you mark it verified."],
  ["Guardian on the device", "Warn or strict, before a message is sealed. Hits are not stored in the cloud."],
  ["Chambers", "A separate lock and a burn date. Unlocking Bleep does not open a Chamber."],
  ["Your region check", "The client only talks to a box that answers ZA-JHB. Anything else fails closed."],
  ["Android build", "The hash page lists the debug APK. It is not the Play Store app."],
];

function Features() {
  return (
    <section className="features" id="features" aria-labelledby="features-heading">
      <h2 id="features-heading">Features</h2>
      <ul>
        {FEATURES.map(([title, body]) => (
          <li key={title}>
            <strong>{title}</strong>
            <p>{body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function accountPath(next: "signin" | "create") {
  const params = new URLSearchParams(location.search);
  params.delete("reset");
  params.delete("confirm");
  const q = params.toString();
  navigate((next === "signin" ? "/signin" : "/register") + (q ? `?${q}` : ""));
}

function RegisterFlow({
  hasVault,
  startMode,
  resetToken,
  confirmToken,
  onDone,
  onUnlock,
}: {
  hasVault: boolean;
  startMode: "create" | "signin" | "reset";
  resetToken: string | null;
  confirmToken: string | null;
  onDone: () => void;
  onUnlock: (mailbox: string) => void;
}) {
  const [mode, setMode] = useState<"create" | "signin" | "reset">(startMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [signInAccount, setSignInAccount] = useState<Awaited<ReturnType<typeof rt.authenticateSignIn>> | null>(null);
  const [localVaultReady, setLocalVaultReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!confirmToken) return;
    void api.confirmAccount(confirmToken).then(() => {
      setNotice("Address confirmed. Sign in to finish setting up your vault.");
      setMode("signin");
    }).catch((ex) => setErr((ex as Error).message));
  }, [confirmToken]);

  if (signInAccount?.mailbox_id) {
    const account = signInAccount;
    const back = () => { setSignInAccount(null); setLocalVaultReady(false); setPin(""); setErr(""); };
    if (localVaultReady) return <RestoreDevice account={account} pin={pin} onDone={onDone} onCancel={back} />;
    return <div className="screen invite-screen"><form className="signin-panel card" onSubmit={async (event) => {
      event.preventDefault();
      if (busy || pin.length < 4) return;
      setBusy(true); setErr("");
      try { await rt.prepareUnlinkedVault(account, pin); setLocalVaultReady(true); }
      catch (failure) { setErr((failure as Error).message); }
      finally { setBusy(false); }
    }}>
      <h1>Set up this device’s vault</h1>
      <p>Set a local PIN. Chats and your Bleep ID become available after you link your existing vault.</p>
      <label>Vault PIN <input required type="password" minLength={4} value={pin} onChange={(event) => setPin(event.target.value)} /></label>
      {err && <p role="alert" className="warn">{err}</p>}
      <button className="primary" disabled={busy}>Link existing vault</button>
      <button type="button" className="ghost" disabled={busy} onClick={back}>Back to sign in</button>
    </form></div>;
  }

  return (
    <div className="screen invite-screen">
      <div className={mode === "signin" ? "signin-panel" : "invite"}>
        {mode !== "signin" && <Features />}
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr("");
            setNotice("");
            setBusy(true);
            try {
              if (mode === "reset") {
                if (!resetToken) throw new Error("Missing reset link.");
                await api.recoverComplete(resetToken, password);
                setNotice("Password updated. The mailbox stays on the device that already holds it.");
                setMode("signin");
                return;
              }
              if (mode === "signin") {
                if (!signInAccount) {
                  const account = await rt.authenticateSignIn(email, password);
                  setPassword("");
                  if (hasVault) {
                    if (!account.mailbox_id) throw new Error("This browser profile already holds a vault. Use another browser profile to set up this account.");
                    onUnlock(account.mailbox_id);
                    return;
                  }
                  setSignInAccount(account);
                  return;
                }
                await rt.finishSignIn(signInAccount, pin);
                onDone();
                return;
              }
              if (password.length < 8) throw new Error("Password should be 8 characters or more.");
              if (password !== again) throw new Error("Passwords do not match.");
              if (pin.length < 4) throw new Error("PIN should be 4 characters or more.");
              if (!name.trim()) throw new Error("Add a display name.");
              const detail = await rt.signUp(email, password, name, pin, freshRecoverySeed(), username);
              if (!rt.snap) {
                setNotice(detail);
                setMode("signin");
                return;
              }
              onDone();
            } catch (ex) {
              setErr((ex as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="chip">ZA-JHB</div>
          <BleepLogo animated />
          <h1>{signInAccount ? "Set up this device" : mode === "signin" ? "Sign in" : mode === "reset" ? "New password" : "Create an account"}</h1>
          {mode !== "reset" && !signInAccount && (
            <>
              <label htmlFor="account-identifier">{mode === "signin" ? "Email or username" : "Email"}</label>
              <input id="account-identifier" value={email} onChange={(e) => setEmail(e.target.value)} type={mode === "signin" ? "text" : "email"} autoComplete={mode === "signin" ? "username" : "email"} autoCapitalize="none" required />
              {mode === "signin" && <p className="note">Use your email or published Bleep handle.</p>}
            </>
          )}
          {!signInAccount && <>
            <label htmlFor="account-password">{mode === "reset" ? "New password" : "Password"}</label>
            <input id="account-password" value={password} onChange={(e) => setPassword(e.target.value)} type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} minLength={8} required />
          </>}
          {mode === "create" && (
            <>
              <label>Password again</label>
              <input value={again} onChange={(e) => setAgain(e.target.value)} type="password" required />
              <label htmlFor="account-username">Username</label>
              <input id="account-username" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())}
                autoComplete="username" autoCapitalize="none" spellCheck={false} required pattern="[a-z][a-z0-9_]{2,23}" placeholder="lebo" />
              <p className="note">Your username is published as your Bleep handle. Use 3 to 24 letters, digits, or underscores, starting with a letter.</p>
              <label>Display name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Lebo" />
            </>
          )}
          {(mode === "create" || signInAccount) && (
            <>
              <label>Bleep lock PIN</label>
              <input value={pin} onChange={(e) => setPin(e.target.value)} type="password" minLength={4} required />
            </>
          )}
          {mode === "create" && <p className="note">The key stays on this device. There is no recovery code.</p>}
          {err && <p className="warn">{err}</p>}
          {notice && <p className="note">{notice}</p>}
          <button className="primary" disabled={busy}>{busy ? "Working…" : signInAccount ? "Open vault" : mode === "signin" ? "Sign in" : mode === "reset" ? "Update password" : "Create account"}</button>
          {signInAccount && <button type="button" className="ghost" disabled={busy} onClick={() => { setSignInAccount(null); setPin(""); setErr(""); }}>Back to sign in</button>}
          {mode === "create" && <button type="button" className="ghost" onClick={() => { setMode("signin"); accountPath("signin"); }}>Sign in</button>}
          {mode === "signin" && !signInAccount && <button type="button" className="ghost" disabled={busy} onClick={() => { setMode("create"); accountPath("create"); }}>Create an account</button>}
          {mode !== "reset" && !signInAccount && (
            <button
              type="button"
              className="ghost"
              onClick={async () => {
                setErr("");
                setNotice("");
                if (!email.trim().includes("@") || email.trim().startsWith("@")) {
                  setErr("Enter the email on the account.");
                  return;
                }
                try {
                  const res = (await api.recover(email.trim())) as { detail: string };
                  setNotice(res.detail);
                } catch (ex) {
                  setErr((ex as Error).message);
                }
              }}
            >
              Forgot password
            </button>
          )}
          {hasVault && mode === "signin" && <p className="note">After signing in, enter your PIN to open the vault on this browser.</p>}
        </form>
      </div>
    </div>
  );
}

function Setup({ err }: { err: string }) {
  return (
    <div className="screen invite-screen">
      <div className="invite">
        <Features />
        <div className="card">
          <div className="chip">JHB · ZA</div>
          <h1>Open Bleep</h1>
          <p className="lead">
            The key is made on this device. A new sign-in cannot open a mailbox that already exists.{" "}
            <a href="/hashes.html">Download Android APK</a>
          </p>
          {err && <p className="warn">{err}</p>}
          <a className="primary" href="/signin" onClick={(e) => { e.preventDefault(); navigate(`/signin${location.search}`); }}>Sign in</a>
          <p className="note"><a href="/register" onClick={(e) => { e.preventDefault(); navigate(`/register${location.search}`); }}>Create an account</a></p>
        </div>
      </div>
    </div>
  );
}

function Lock({
  onDone,
  onErased,
  err,
  setErr,
  expectedMailbox,
  onBack,
}: {
  onDone: () => void;
  onErased: () => void;
  err: string;
  setErr: (s: string) => void;
  expectedMailbox?: string;
  onBack?: () => void;
}) {
  const [pin, setPin] = useState("");
  return (
    <div className="screen">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setErr("");
          try {
            await rt.unlock(pin, expectedMailbox);
            onDone();
          } catch (ex) {
            const msg = (ex as Error).message || "";
            if (msg.includes("erased")) {
              setErr("This device was erased. Local files on this browser are gone.");
              onErased();
              return;
            }
            setErr(msg === "This vault belongs to a different account." ? msg : "Wrong PIN or damaged vault.");
          }
        }}
      >
        <div className="chip">ZA-JHB</div>
        <h1>Bleep is locked</h1>
        <p className="lead">Short auto-lock. A stolen phone with the screen off should hit this, not your threads.</p>
        <label>PIN</label>
        <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoFocus />
        {err && <p className="warn">{err}</p>}
        <button className="primary">Unlock</button>
        {onBack && <button type="button" className="ghost" onClick={onBack}>Back to sign in</button>}
      </form>
    </div>
  );
}

function MeCard({ compact = false }: { compact?: boolean }) {
  const id = rt.identity()!;
  const code = bleepCode(id);
  const short = rt.snap?.settings.shortId ? formatShortId(rt.snap.settings.shortId) : "";
  const avatarId = rt.snap?.settings.avatarId;
  const [qr, setQr] = useState("");
  const [full, setFull] = useState(false);
  const [photoErr, setPhotoErr] = useState("");
  useEffect(() => {
    void QRCode.toDataURL(short || code, { margin: 1, width: 220 }).then(setQr);
  }, [short, code]);
  return (
    <div className={compact ? "mine" : "screen"}>
      <div className="card">
        <Face id={avatarId} letter={id.displayName} />
        <h1>{id.displayName}</h1>
        <label className="ghost" style={{ display: "inline-block" }}>
          Profile photo
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              setPhotoErr("");
              try {
                const photo = await readMedia(f, 512);
                await rt.setProfilePhoto(photo.bytes, photo.mime);
              } catch (err) {
                setPhotoErr((err as Error).message);
              }
            }}
          />
        </label>
        {avatarId && (
          <button type="button" className="ghost" onClick={() => void rt.clearProfilePhoto()}>Remove photo</button>
        )}
        {photoErr && <p className="warn">{photoErr}</p>}
        <p className="note">Accepted people receive this photo in a sealed envelope. There is no public photo.</p>
        <p className="lead">This Bleep ID is eight characters. A hyphen is optional. Someone can paste it, scan the QR, or add a published handle.</p>
        {qr && <div className="qrbox"><img src={qr} width={220} height={220} alt="Bleep QR" /></div>}
        <div className="code" style={{ fontSize: 28, letterSpacing: "0.08em" }}>{short || "…"}</div>
        <button type="button" className="ghost" onClick={() => setFull((v) => !v)}>{full ? "Hide long code" : "Long code"}</button>
        {full && <div className="code">{code}</div>}
        <p className="note" style={{ marginTop: 12 }}>
          Two people on one machine: open <code>/app?p=alice</code> and <code>/app?p=bob</code>.
        </p>
      </div>
    </div>
  );
}

type FileBits = { name: string; mime: string; bytes: Uint8Array };

function ThreadView({
  thread,
  onBack,
  onGuardian,
  jumpTo,
  onJumpUsed,
  onCheckIn,
  onPlan,
}: {
  thread: Thread;
  onBack: () => void;
  jumpTo?: string;
  onJumpUsed: () => void;
  onCheckIn: (guest: string) => void;
  onPlan: (message: Message) => void;
  onGuardian: (h: Hit[], text: string, files: FileBits[], viewOnce: boolean) => void;
}) {
  const snap = rt.snap!;
  const peer = thread.peerMailboxId ? snap.peers[thread.peerMailboxId] : undefined;
  const msgs = snap.messages[thread.id] ?? [];
  const [text, setText] = useState(thread.draft);
  const [viewOnce, setViewOnce] = useState(false);
  const [recOn, setRecOn] = useState(false);
  const [menu, setMenu] = useState(false);
  const directContact = thread.kind === "dm" && peer?.accepted && !peer.blocked && !snap.blocked.includes(peer.mailboxId) ? peer : undefined;
  const [leaveAsk, setLeaveAsk] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);
  const [laterAt, setLaterAt] = useState("");
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQ, setPollQ] = useState("");
  const [pollOpts, setPollOpts] = useState(["", ""]);
  const [nick, setNick] = useState(peer?.nickname ?? "");
  const recRef = useRef<MediaRecorder | null>(null);
  const holdRef = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView();
    thread.unread = 0;
    rt.bump();
  }, [msgs.length, thread]);

  useEffect(() => {
    if (!jumpTo) return;
    const target = document.getElementById(`message-${jumpTo}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
    onJumpUsed();
  }, [jumpTo, thread.id]);

  const send = async (files: FileBits[] = []) => {
    try {
      const hits = await rt.sendText(thread, text, files, viewOnce);
      if (hits && hits.length) onGuardian(hits, text, files, viewOnce);
      else {
        setText("");
        setViewOnce(false);
      }
    } catch (e) {
      alert((e as Error).message);
    }
  };

  return (
    <>
      <div className="thead">
        <button className="iconbtn" aria-label="Back" onClick={onBack}><Icon d={ICON.back} /></button>
        <Face id={thread.kind === "dm" ? peer?.avatarId : undefined} letter={thread.title} ember={thread.kind === "chamber"} />
        <div className="grow">
          <h2>{thread.title}</h2>
          <div className="sub">
            {peer ? (peer.verified ? "verified · " : "unverified · ") : ""}
            {thread.peerTypingUntil && thread.peerTypingUntil > Date.now() ? "typing · " : ""}
            {disappearPhrase(thread.disappearingSec)}
            {peer?.nickname ? ` · ${peer.displayName}` : ""}
            {" · The Android app blocks the system screenshot. This browser cannot. A photograph of the screen still works."}
            <span className={"tick" + (thread.receipts ? " read" : "")} role="img" aria-label={thread.receipts ? "Read receipts on" : "Read receipts off"}>
              <Icon d={thread.receipts ? ICON.checks : ICON.check} />
            </span>
          </div>
        </div>
        {peer && thread.kind === "dm" && (
          <>
            <button className="iconbtn" aria-label="Call" onClick={() => void rt.startCall(peer, "audio")}><Icon d={ICON.phone} /></button>
            <button className="iconbtn" aria-label="Video" onClick={() => void rt.startCall(peer, "video")}><Icon d={ICON.video} /></button>
          </>
        )}
        <button className="iconbtn" aria-label="Thread menu" onClick={() => setMenu(true)}>···</button>
      </div>
      {menu && (
        <div className="sheet" onClick={() => setMenu(false)}>
          <div className="panel" onClick={(e) => e.stopPropagation()}>
            <h3>{thread.title}</h3>
            <div className="actions">
              <button onClick={() => { setMenu(false); setMediaOpen(true); }}>Photos and files</button>
              {directContact && <button onClick={() => onCheckIn(directContact.mailboxId)}>Check in by...</button>}
            </div>
            {peer && thread.kind !== "chamber" && (
              <SafetyMenu
                thread={thread}
                peer={peer}
                nick={nick}
                onNick={setNick}
                onDone={() => setMenu(false)}
              />
            )}
            {thread.kind === "group" && thread.groupId && (
              <div className="actions">
                {leaveAsk ? (
                  <>
                    <p className="hint">Leave this group? People already in it keep their copy.</p>
                    <button
                      className="danger"
                      onClick={() => {
                        void rt.leaveGroup(thread.groupId || "").then(() => {
                          setMenu(false);
                          onBack();
                        }).catch((e: Error) => alert(e.message));
                      }}
                    >
                      Leave group
                    </button>
                    <button onClick={() => setLeaveAsk(false)}>Stay</button>
                  </>
                ) : (
                  <button onClick={() => setLeaveAsk(true)}>Leave group</button>
                )}
              </div>
            )}
            {thread.kind === "chamber" && thread.chamberId && (
              <div className="actions">
                <button onClick={() => { rt.lockChamber(thread.chamberId!); setMenu(false); }}>Lock</button>
                <button className="danger" onClick={() => { rt.burnChamber(thread.chamberId!); setMenu(false); }}>Burn</button>
              </div>
            )}
          </div>
        </div>
      )}
      {peer?.safetyChanged && (
        <div className="empty warn" style={{ padding: 10 }}>
          Safety number changed. This is a new key. Check with them before you send — the composer is blocked until you mark verified.
        </div>
      )}
      {peer && !peer.verified && !peer.safetyChanged && (
        <div className="empty" style={{ padding: 10 }}>
          Safety number not verified. A key-change will block, not toast.
        </div>
      )}
      {thread.lockedStub ? (
        <ChamberUnlock id={thread.chamberId || ""} />
      ) : (
      <div className="msgs">
        {msgs.map((m) => (
          <Bubble
            key={m.id}
            msg={m}
            mine={m.fromMe}
            onPlan={directContact && m.kind === "text" && !m.deleted && !m.viewOnce && !m.expiresAt ? () => onPlan(m) : undefined}
            pause={directContact && snap.settings.guardianMode !== "off" && !m.fromMe && !m.deleted && !m.viewOnce && m.kind === "text" ? guardianPause(m.text) : undefined}
            onCall={directContact && !directContact.safetyChanged ? () => rt.startCall(directContact, "audio") : undefined}
            onVerify={() => setMenu(true)}
            onReply={() => {
              if (m.deleted || m.kind === "system") return;
              thread.replyTo = m.id;
              thread.replyText = replySnippet(m.text, m.kind);
              rt.bump();
            }}
            onReact={(e) => rt.react(thread, m, e)}
            onDel={() => rt.deleteForMe(m)}
            onDelAll={() => void rt.deleteForEveryone(thread, m)}
            onOpenHeld={() => {
              if (m.viewOnce) void rt.consumeViewOnce(m);
              else void rt.openHeld(m);
            }}
            onEdit={() => {
              const next = window.prompt("Edit (signed follow-up, not a relay history)", m.text);
              if (next != null) void rt.editMessage(thread, m, next);
            }}
            onStar={() => rt.toggleStar(m)}
            onVote={(option) => void rt.votePoll(thread, m.id, option)}
            onClosePoll={() => void rt.closePollMessage(thread, m.id)}
          />
        ))}
        <div ref={end} />
      </div>
      )}
      {mediaOpen && <MediaGrid msgs={msgs} onClose={() => setMediaOpen(false)} />}
      {thread.lockedStub ? null : <div className="composer">
        {thread.replyText && (
          <div className="replybar">
            <span>{thread.replyText}</span>
            <button type="button" aria-label="Cancel reply" onClick={() => { thread.replyTo = undefined; thread.replyText = undefined; rt.bump(); }}>×</button>
          </div>
        )}
        <div className="composer-tools">
        <label className="iconbtn" title="Photo or file" aria-label="Photo or file">
          <Icon d={ICON.clip} />
          <input
            type="file"
            className="hidden"
            accept="image/*,video/*,audio/*,.pdf,.apk,application/*"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const bytes = new Uint8Array(await f.arrayBuffer());
              await send([{ name: f.name, mime: f.type || "application/octet-stream", bytes }]);
              e.target.value = "";
            }}
          />
        </label>
        <button
          className="iconbtn"
          aria-label={recOn ? "Stop recording" : "Hold to record a voice note"}
          title="Voice note. Hold to record."
          onPointerDown={async (e) => {
            if (recRef.current) return;
            holdRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            let stream: MediaStream;
            try {
              stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            } catch {
              holdRef.current = false;
              return;
            }
            if (!holdRef.current) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            const mr = new MediaRecorder(stream);
            const chunks: Blob[] = [];
            mr.ondataavailable = (ev) => chunks.push(ev.data);
            mr.onstop = async () => {
              stream.getTracks().forEach((t) => t.stop());
              recRef.current = null;
              setRecOn(false);
              const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
              const bytes = new Uint8Array(await blob.arrayBuffer());
              await send([{ name: "voice.webm", mime: blob.type, bytes }]);
            };
            recRef.current = mr;
            setRecOn(true);
            mr.start();
          }}
          onPointerUp={() => {
            holdRef.current = false;
            recRef.current?.stop();
          }}
          onPointerCancel={() => {
            holdRef.current = false;
            recRef.current?.stop();
          }}
        >
          {recOn ? <Icon d={ICON.stop} /> : <Icon d={ICON.mic} />}
        </button>
        <button
          type="button"
          className={"iconbtn once" + (viewOnce ? " on" : "")}
          title="Open once, then drop. Not screenshot-proof."
          aria-label="Open once"
          aria-pressed={viewOnce}
          onClick={() => setViewOnce((v) => !v)}
        >
          <Icon d={ICON.eye} />
        </button>
        {thread.kind === "dm" && peer && <LiveLocation thread={thread} />}
        </div>
        <div className="composer-entry">
        <EmojiComposer value={text} onChange={setText}><DraftTextarea
          rows={1}
          placeholder="Message"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            rt.sendTyping(thread);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        /></EmojiComposer>
        <button className="iconbtn primary" aria-label="Send" onClick={() => void send()}><Icon d={ICON.send} /></button>
        </div>
        <div className="composer-tools">
        {(thread.kind === "dm" || thread.kind === "group") && (
          <button type="button" className="ghost" onClick={() => setLaterOpen((v) => !v)}>Send later</button>
        )}
        {thread.kind === "group" && (
          <button type="button" className="ghost" onClick={() => setPollOpen((v) => !v)}>Poll</button>
        )}
        </div>
      </div>}
      {laterOpen && (thread.kind === "dm" || thread.kind === "group") && (
        <div className="replybar">
          <p className="note">Sends while Bleep is open on this device. If Bleep is closed, it sends the next time you open it. The relay does not see it early.</p>
          <input type="datetime-local" value={laterAt} onChange={(e) => setLaterAt(e.target.value)} aria-label="Send at" />
          <button type="button" className="ghost" onClick={() => {
            const when = new Date(laterAt).getTime();
            if (!text.trim() || !when || when <= Date.now()) return;
            alert(rt.scheduleText(thread, text, when));
            setText("");
            setLaterOpen(false);
          }}>Schedule</button>
        </div>
      )}
      {pollOpen && thread.kind === "group" && (
        <div className="replybar">
          <input value={pollQ} onChange={(e) => setPollQ(e.target.value)} placeholder="Question" aria-label="Poll question" />
          {pollOpts.map((opt, i) => (
            <input key={i} value={opt} onChange={(e) => setPollOpts((prev) => prev.map((v, n) => n === i ? e.target.value : v))} placeholder={"Choice " + (i + 1)} aria-label={"Choice " + (i + 1)} />
          ))}
          {pollOpts.length < 4 && <button type="button" className="ghost" onClick={() => setPollOpts((prev) => [...prev, ""])}>Add choice</button>}
          <button type="button" className="ghost" onClick={() => void rt.sendPoll(thread, pollQ, pollOpts).then(() => { setPollOpen(false); setPollQ(""); setPollOpts(["", ""]); }).catch((e) => alert((e as Error).message))}>Send poll</button>
        </div>
      )}
    </>
  );
}

function LiveLocation({ thread }: { thread: Thread }) {
  const [on, setOn] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!on || !navigator.geolocation) return;
    const until = Date.now() + 15 * 60 * 1000;
    let last = 0;
    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now > until) {
          setOn(false);
          return;
        }
        if (now - last < 20000) return;
        last = now;
        void rt.sendLocation(thread, pos.coords.latitude, pos.coords.longitude, until);
      },
      () => setErr("Location permission was not granted."),
      { enableHighAccuracy: true, maximumAge: 10000 },
    );
    return () => navigator.geolocation.clearWatch(watch);
  }, [on, thread]);
  if (!navigator.geolocation) return null;
  return (
    <button type="button" className="ghost" onClick={() => { setErr(""); setOn((v) => !v); }}>
      {on ? "Stop live location" : "Live location"}
      {err ? ` ${err}` : ""}
    </button>
  );
}

function ChannelsPane() {
  const [items, setItems] = useState<{ id: string; name: string }[]>([]);
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(() => {
    const channel = new URLSearchParams(location.search).get("channel");
    return channel && /^[a-f0-9]{16}$/.test(channel) ? channel : null;
  });
  const [channelName, setChannelName] = useState("");
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [posts, setPosts] = useState<{ id: string; name: string; text: string }[]>([]);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const load = () => {
    if (!rt.token) return;
    setLoading(true);
    setErr("");
    void api.channels(rt.token, query).then((body) => {
      setItems((body as { items: { id: string; name: string }[] }).items ?? []);
    }).catch((e) => setErr((e as Error).message)).finally(() => setLoading(false));
  };
  useEffect(load, []);
  useEffect(() => {
    if (!open || !rt.token) return;
    let current = true;
    setPosts([]);
    setChannelName("");
    void api.channelPosts(rt.token, open).then((body) => {
      if (current) {
        setChannelName(body.name);
        setPosts((body as { posts: { id: string; name: string; text: string }[] }).posts ?? []);
      }
    }).catch((e) => { if (current) setErr((e as Error).message); });
    return () => { current = false; };
  }, [open]);
  const followed = rt.snap?.followedChannels ?? {};
  function follow(id: string, label: string) {
    const snap = rt.snap;
    if (!snap) return;
    const next = { ...snap.followedChannels };
    if (id in next) delete next[id];
    else next[id] = label;
    snap.followedChannels = next;
    rt.bump();
  }
  return (
    <div className="channel-discovery">
      <p className="note">A public channel is readable by any Bleep account. The relay stores the text in the clear.</p>
      {message && <p role="status">{message}</p>}
      {Object.keys(followed).length > 0 && <section><h3>Following</h3>
        {Object.entries(followed).map(([id, label]) => <div className="channel-follow-row" key={id}>
          <button className="row discovery-row" onClick={() => setOpen(id)}>{label}</button>
          <button className="ghost top-action" onClick={() => follow(id, label)}>Unfollow</button>
        </div>)}
      </section>}
      <form className="channel-form" onSubmit={(e) => { e.preventDefault(); load(); }}>
        <input aria-label="Search channels" placeholder="Search channels" maxLength={40} value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="ghost top-action" disabled={loading}>Search</button>
      </form>
      {err && <p className="warn" role="alert">{err} <button type="button" className="ghost top-action" onClick={load}>Refresh channels</button></p>}
      {loading && <p className="note" role="status">Loading channels…</p>}
      {!loading && !err && items.length === 0 && <p className="note">No public channels yet.</p>}
      {items.filter((ch) => !(ch.id in followed)).map((ch) => (
        <div className="channel-follow-row" key={ch.id}>
          <button type="button" className="row discovery-row" aria-expanded={open === ch.id} onClick={() => setOpen(open === ch.id ? null : ch.id)}>
            <span className="channel-mark" aria-hidden="true">{ch.name.slice(0, 1).toUpperCase()}</span><span className="grow">{ch.name}</span>
          </button>
          <button className="ghost top-action" onClick={() => follow(ch.id, ch.name)}>Follow</button>
        </div>
      ))}
      <button type="button" className="ghost top-action" aria-expanded={showCreate} onClick={() => setShowCreate(!showCreate)}>+ Create channel</button>
      {showCreate && <form className="channel-form" onSubmit={(e) => {
        e.preventDefault();
        if (!rt.token || !name.trim() || creating) return;
        setCreating(true);
        void api.createChannel(rt.token, name.trim()).then(() => { setName(""); setShowCreate(false); load(); })
          .catch((ex) => setErr((ex as Error).message)).finally(() => setCreating(false));
      }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Channel name" aria-label="Channel name" />
        <button className="ghost top-action" type="submit" disabled={creating || !name.trim()}>Create</button>
      </form>}
      {open && (
        <div className="channel-posts" key={open}>
          <h3>{channelName || items.find((channel) => channel.id === open)?.name || "Channel"}</h3>
          {channelName && <button className="ghost top-action" onClick={async () => {
            try {
              const url = new URL("/app", location.origin);
              url.searchParams.set("channel", open);
              await navigator.clipboard.writeText(url.href);
              setMessage("Channel link copied.");
            } catch { setErr("Could not copy the channel link."); }
          }}>Copy channel link</button>}
          {posts.map((p) => <p key={p.id}><b>{p.name}</b> {p.text}</p>)}
          <form onSubmit={(e) => {
            e.preventDefault();
            if (!rt.token || !text.trim()) return;
            const who = rt.snap?.settings.handle || rt.snap?.identity.displayName || "Someone";
            void api.postChannel(rt.token, open, text.trim(), who).then(() => {
              setText("");
              return api.channelPosts(rt.token!, open);
            }).then((body) => setPosts((body as { posts: { id: string; name: string; text: string }[] }).posts ?? [])).catch((ex) => setErr((ex as Error).message));
          }}>
            <EmojiComposer value={text} onChange={setText}><input value={text} onChange={(e) => setText(e.target.value)} placeholder="Post" aria-label="Post" /></EmojiComposer>
            <button className="ghost" type="submit">Post</button>
          </form>
        </div>
      )}
    </div>
  );
}

function ChamberUnlock({ id }: { id: string }) {
  const [pin, setPin] = useState("");
  return (
    <div className="screen">
      <div className="card">
        <h1>Chamber locked</h1>
        <p className="lead">Main Bleep being unlocked does not open this vault. Enter the Chamber PIN.</p>
        <input type="password" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="Chamber PIN" />
        <button className="primary" onClick={() => void rt.unlockChamber(id, pin).then((ok) => { if (!ok) setPin(""); })}>Unlock Chamber</button>
      </div>
    </div>
  );
}

function CallOverlay() {
  const c = rt.call;
  const audio = useRef<HTMLAudioElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = c.media === "video" ? video.current : audio.current;
    if (el && c.remoteStream) el.srcObject = c.remoteStream;
  }, [c.remoteStream, c.media]);
  const name = c.peer?.nickname || c.peer?.displayName || "peer";
  return (
    <div className="sheet">
      <div className="panel call-panel">
        <h3>{c.phase === "active" ? "In call" : c.phase === "ringing-in" ? "Incoming call" : c.phase === "ringing-out" ? "Ringing…" : "Calling…"}</h3>
        <p className="reason">{name} · {c.media} · signalling is sealed. TURN never sees a name.</p>
        {c.media === "audio" && <audio ref={audio} autoPlay />}
        {c.media === "video" && <video ref={video} autoPlay playsInline style={{ width: "100%", borderRadius: 8, background: "#000" }} />}
        <div className="actions">
          {c.phase === "ringing-in" && <button className="go" onClick={() => void rt.acceptCall()}>Answer</button>}
          <button className="danger" onClick={() => void rt.hangup()}>
            {c.phase === "ringing-in" ? "Decline" : "Hang up"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Bubble({
  msg, mine, onReply, onReact, onDel, onDelAll, onOpenHeld, onEdit, onStar, onVote, onClosePoll, onPlan, pause, onCall, onVerify,
}: {
  msg: Message;
  mine: boolean;
  onReply: () => void;
  onReact: (e: string) => void;
  onDel: () => void;
  onDelAll: () => void;
  onOpenHeld: () => void;
  onEdit: () => void;
  onStar: () => void;
  onVote: (option: number) => void;
  onClosePoll: () => void;
  onPlan?: () => void;
  pause?: string;
  onCall?: () => Promise<void>;
  onVerify?: () => void;
}) {
  const [dismissedPause, setDismissedPause] = useState<string>();
  const [callError, setCallError] = useState("");
  const onceHidden = Boolean(msg.viewOnce && !msg.viewed && !mine && !msg.deleted);
  const [url, setUrl] = useState<string | null>(null);
  const hold = useRef(0);
  const start = useRef({ x: 0, y: 0 });
  useEffect(() => {
    if (onceHidden || !msg.attachmentId || msg.deleted || msg.needsDownload) return;
    let revoke = "";
    let dead = false;
    void rt.vault.getAttachment(msg.attachmentId).then((att) => {
      if (!att || dead) return;
      revoke = URL.createObjectURL(new Blob([att.bytes.slice().buffer], { type: att.mime }));
      setUrl(revoke);
    });
    return () => {
      dead = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [msg.attachmentId, msg.deleted, msg.needsDownload, onceHidden]);
  if (msg.kind === "system") return <div className="bubble sys">{msg.text}</div>;
  const onBody = (target: EventTarget | null) => {
    const el = target as HTMLElement | null;
    return !el?.closest("button, a, audio, video, input, summary");
  };
  return (
    <div
      id={`message-${msg.id}`} tabIndex={-1}
      className={"bubble" + (mine ? " me" : "") + (msg.kind === "voice" && url && !msg.deleted ? " voice" : "")}
      title="Press and hold to reply"
      onContextMenu={(e) => {
        e.preventDefault();
        if (!onBody(e.target)) return;
        onReply();
      }}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse" || e.button !== 0 || !onBody(e.target)) return;
        start.current = { x: e.clientX, y: e.clientY };
        window.clearTimeout(hold.current);
        hold.current = window.setTimeout(() => onReply(), 480);
      }}
      onPointerMove={(e) => {
        if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 16) window.clearTimeout(hold.current);
      }}
      onPointerUp={() => window.clearTimeout(hold.current)}
      onPointerCancel={() => window.clearTimeout(hold.current)}
    >
      {msg.deleted ? <div className="t" style={{ color: "var(--faint)" }}>Deleted on this device</div> : (
        <>
          {msg.replyText && <div className="quote">{msg.replyText}</div>}
          {onceHidden ? (
            <button type="button" className="ghost" onClick={onOpenHeld}>View once — tap to open. Capture is still possible.</button>
          ) : (
            <>
              {msg.needsDownload && (
                <button className="ghost" onClick={onOpenHeld}>Tap to open {msg.name || "file"}. Low Data waits until you ask. Public Bleep did not scan this in the cloud.</button>
              )}
              {!msg.needsDownload && msg.kind === "photo" && url && <img className="media" src={url} alt="" />}
              {!msg.needsDownload && msg.kind === "voice" && url && <audio controls src={url} aria-label="Voice note" />}
              {!msg.needsDownload && msg.kind === "file" && <div className="t">File: {msg.name}</div>}
              {msg.kind === "call" && <div className="t">☎ {msg.text}</div>}
              {msg.kind === "poll" && msg.poll && (
                <div className="t">
                  <div>{msg.poll.question}</div>
                  {msg.poll.options.map((opt, i) => (
                    <button key={i} type="button" className="ghost" disabled={msg.poll?.closed} onClick={() => onVote(i)}>
                      {opt} · {tally(msg.poll!)[i]}
                    </button>
                  ))}
                  <div className="note">Counts are what this device has opened.</div>
                  {mine && !msg.poll.closed && <button type="button" className="ghost" onClick={onClosePoll}>Close poll</button>}
                </div>
              )}
              {msg.text && msg.kind !== "call" && msg.kind !== "poll" && (
                <div className="t" onDoubleClick={mine ? onEdit : undefined}>
                  {msg.text}
                  {msg.edited ? " (edited)" : ""}
                  {msg.viewOnce ? " · Open once" : ""}
                </div>
              )}
              {msg.viewOnce && !msg.text && msg.kind !== "call" && <div className="t">Open once</div>}
            </>
          )}
        </>
      )}
      {pause && dismissedPause !== msg.text && <aside className="guardian-pause">
        <strong>Guardian Pause</strong>
        <p>{pause}</p>
        <div className="guardian-pause-actions">
          {onCall && <button className="ghost" onClick={() => {
            setCallError("");
            void onCall().catch((error: Error) => setCallError(error.message));
          }}>Call contact</button>}
          {onVerify && <button className="ghost" onClick={onVerify}>Review contact verification</button>}
          <button className="ghost" onClick={() => setDismissedPause(msg.text)}>Dismiss</button>
        </div>
        {callError && <p role="status" className="warn">{callError}</p>}
      </aside>}
      <div className="at">
        {fmtTime(msg.at)} {msg.reacted ?? ""} <Receipt status={msg.status} />
        <details className="message-actions" onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }} onClick={(event) => {
          if (!(event.target as Element).closest("button")) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }}>
          <summary aria-label="Message options" title="Message options">⋯</summary>
          <div>
        {onPlan && <button className="ghost" onClick={onPlan}>Create plan</button>}
        <button className="iconbtn tiny" aria-label={msg.starred ? "Unstar" : "Star"} onClick={onStar}>{msg.starred ? "★" : "☆"}</button>
        <button className="iconbtn tiny" aria-label="Reply" onClick={onReply}>↩</button>
        <EmojiPicker label="React" onPick={onReact} />
        <button className="iconbtn tiny" aria-label="Delete for me" title="Delete for me" onClick={onDel}>×</button>
        {mine && (
          <button className="iconbtn tiny" aria-label="Delete for everyone" title="Delete for everyone — they may honour it. Not screenshot-proof." onClick={onDelAll}>
            <Icon d={ICON.trash} />
          </button>
        )}
          </div>
        </details>
      </div>
    </div>
  );
}

function DraftTextarea(props: React.ComponentPropsWithoutRef<"textarea">) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = ref.current!;
    const fit = () => {
      field.style.height = "0px";
      field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
    };
    fit();
    let width = field.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (width === field.offsetWidth) return;
      width = field.offsetWidth;
      fit();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [props.value]);
  return <textarea {...props} ref={ref} aria-label="Message" />;
}

function MediaGrid({ msgs, onClose }: { msgs: Message[]; onClose: () => void }) {
  const items = msgs.filter((m) => !m.deleted && (m.kind === "photo" || m.kind === "file" || m.kind === "voice"));
  return (
    <div className="sheet" onClick={onClose}>
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <h3>Photos and files</h3>
        <p className="note">From this chat, on this device.</p>
        {items.length === 0 && <p className="note">None yet.</p>}
        <div className="media-grid">
          {items.map((m) => <MediaTile key={m.id} msg={m} />)}
        </div>
        <div className="actions"><button onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function MediaTile({ msg }: { msg: Message }) {
  const hidden = Boolean(msg.viewOnce && !msg.viewed && !msg.fromMe);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (hidden || !msg.attachmentId || msg.needsDownload) return;
    let revoke = "";
    let dead = false;
    void rt.vault.getAttachment(msg.attachmentId).then((att) => {
      if (!att || dead) return;
      revoke = URL.createObjectURL(new Blob([att.bytes.slice().buffer], { type: att.mime }));
      setUrl(revoke);
    });
    return () => {
      dead = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [msg.attachmentId, msg.needsDownload, hidden]);
  if (hidden) return <button type="button" className="filetile" onClick={() => void rt.consumeViewOnce(msg)}>Open once</button>;
  if (msg.kind === "photo" && url) return <img src={url} alt="" />;
  return <button type="button" className="filetile" onClick={() => void rt.openHeld(msg)}>{msg.kind === "voice" ? "Voice note" : msg.name || "File"}</button>;
}

function SafetyMenu({ thread, peer, nick, onNick, onDone }: { thread: Thread; peer: Peer; nick: string; onNick: (v: string) => void; onDone: () => void }) {
  const snap = rt.snap!;
  const num = useMemo(() => pairSafety(snap.identity, peer), [snap.identity, peer]);
  return (
    <div>
          <h3>Safety number</h3>
          <p className="safety">{num}</p>
          <p className="note">Compare this in person or by a second channel. A change is a new key.</p>
          <div className="actions">
            <button onClick={() => { rt.verifyPeer(peer); onDone(); }}>Mark verified</button>
            <button onClick={() => rt.cycleDisappear(thread)}>{disappearAction(thread.disappearingSec)}</button>
            <button
              className={thread.receipts ? "on" : ""}
              aria-pressed={thread.receipts}
              aria-label={thread.receipts ? "Read receipts on" : "Read receipts off"}
              title={thread.receipts ? "Read receipts on" : "Read receipts off"}
              onClick={() => { thread.receipts = !thread.receipts; rt.bump(); }}
            >
              <Icon d={thread.receipts ? ICON.checks : ICON.check} />
            </button>
            <button onClick={() => { thread.typing = !thread.typing; rt.bump(); }}>
              {thread.typing ? "Typing off" : "Typing on"}
            </button>
          </div>
          <div className="actions">
            <button onClick={() => rt.pinThread(thread)}>{thread.pinned ? "Unpin" : "Pin"}</button>
            <button onClick={() => rt.muteThread(thread)}>{muteAction(thread)}</button>
            <button onClick={() => rt.archiveThread(thread)}>{thread.archived ? "Unarchive" : "Archive"}</button>
          </div>
          <div className="actions">
            <button onClick={() => void rt.startChamber(peer)}>Start a Chamber…</button>
            <button className="danger" onClick={() => { rt.block(peer); onDone(); }}>Block</button>
          </div>
          <label>Private name</label>
          <input value={nick} onChange={(e) => onNick(e.target.value)} placeholder="Only on this device" />
          <div className="actions">
            <button onClick={() => { rt.setNickname(peer, nick); onDone(); }}>Save private name</button>
          </div>
    </div>
  );
}

function Requests({ onAccepted, onJoined }: { onAccepted: (threadId: string) => void; onJoined: (threadId: string) => void }) {
  const snap = rt.snap!;
  if (snap.requests.length === 0) return <div className="empty">No requests. Unknown Bleep codes cannot dump a thread into your inbox.</div>;
  const grouped = new Map<string, typeof snap.requests>();
  for (const r of snap.requests) {
    const k = r.fromMailbox || "?";
    grouped.set(k, [...(grouped.get(k) ?? []), r]);
  }
  return (
    <div className="list">
      {[...grouped.entries()].map(([mid, msgs]) => {
        const peer = snap.peers[mid];
        const hello = [...msgs].reverse().find((m) => m.text)?.text;
        return (
          <div key={mid} className="row" style={{ gridTemplateColumns: "40px 1fr" }}>
            <Face id={peer?.avatarId} letter={peer?.displayName || "?"} />
            <div>
              <div className="name">{peer?.displayName || mid.slice(0, 8)}</div>
              <div className="preview">
                {msgs.some((m) => m.chamberInvite)
                  ? "Chamber invite — both of you must accept. Screenshots are not ours to delete."
                  : msgs.some((m) => m.groupId)
                  ? hello || "Group invite. Join is explicit."
                  : hello || "Request to message — accept before a thread opens."}
              </div>
              <div className="actions">
                <button onClick={() => rt.declineRequest(mid)}>Decline</button>
                {msgs.some((m) => m.chamberInvite) ? (
                  <button className="go" onClick={() => rt.acceptChamber(mid, msgs.find((m) => m.burnAt)?.burnAt)}>
                    Accept Chamber
                  </button>
                ) : msgs.some((m) => m.groupId) ? (
                  <button
                    className="go"
                    onClick={() => {
                      const g = msgs.find((m) => m.groupId)!;
                      rt.acceptGroup(mid, g.groupId!, g.groupName || "Group");
                      onJoined("g:" + g.groupId);
                    }}
                  >
                    Join group
                  </button>
                ) : (
                  <button className="go" onClick={() => { const id = rt.acceptRequest(mid); if (id) onAccepted(id); }}>Accept</button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StatusPane() {
  const [text, setText] = useState("");
  const [file, setFile] = useState<FileBits | null>(null);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [opened, setOpened] = useState<{ id: string; from: string } | null>(null);
  const [viewed, setViewed] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const snap = rt.snap!;
  const live = snap.statuses.filter((s) => !s.deleted && s.until > Date.now()).sort((a, b) => b.at - a.at);
  const own = live.filter((s) => s.fromMailbox === snap.identity.mailboxId);
  const others = live.filter((s) => s.fromMailbox !== snap.identity.mailboxId && !snap.blocked.includes(s.fromMailbox));
  const statusKey = (s: typeof live[number]) => `${s.fromMailbox}/${s.id}/${s.revision ?? 0}`;
  const selected = live.find((s) => s.id === opened?.id && s.fromMailbox === opened?.from);
  const open = (s: typeof live[number]) => {
    setOpened({ id: s.id, from: s.fromMailbox });
    setViewed((seen) => new Set(seen).add(statusKey(s)));
  };
  function statusRow(s: typeof live[number]) {
    return <button key={statusKey(s)} className="row discovery-row status-row" onClick={() => open(s)}>
      <span className={viewed.has(statusKey(s)) ? "status-ring seen" : "status-ring"}>
        <Face id={snap.peers[s.fromMailbox]?.avatarId} letter={s.fromName} />
      </span>
      <span className="grow"><strong>{s.fromName}</strong><br /><time className="note" dateTime={new Date(s.at).toISOString()}>{fmtTime(s.at)}</time></span>
      <span aria-hidden="true">›</span>
    </button>;
  }
  const share = (anyway = false) => {
    const body = text.trim();
    if (busy || (!body && !file && !editing)) return;
    const peers = Object.values(snap.peers).filter((p) => p.accepted && !p.blocked);
    if (!anyway) {
      const found = rt.previewHits(body, file ? [file] : [], peers);
      if (found.length) {
        setHits(found);
        return;
      }
    }
    setBusy(true);
    void rt.publishStatus(body, file ?? undefined, editing ?? undefined).then(() => {
      setText("");
      setFile(null);
      setHits(null);
      setErr("");
      setComposing(false);
      setEditing(null);
    }).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  return (
    <div className="settings">
      <button className="row discovery-row status-row" onClick={() => { setEditing(null); setText(""); setFile(null); setComposing(true); }}>
        <span className="channel-mark" aria-hidden="true">+</span><span className="grow"><strong>Add status</strong><br /><span className="note">Shared with accepted contacts for 24 hours</span></span>
      </button>
      {err && <p className="warn" role="alert">{err}</p>}
      {composing && <section className="status-composer">
        <h3>{editing ? "Edit status" : "New status"}</h3>
        <EmojiComposer value={text} onChange={setText}><textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Status" style={{ width: "100%", background: "var(--ink)", border: "1px solid var(--rule)", borderRadius: 8, padding: 8 }} /></EmojiComposer>
        <label className="ghost" style={{ display: "inline-block", marginTop: 8 }}>
          Add photo, voice, or file
          <input
            type="file"
            className="hidden"
            accept="image/*,video/*,audio/*,.pdf,application/*"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              setErr("");
              try {
                setFile(await readMedia(f, 1280));
              } catch (ex) {
                setErr((ex as Error).message);
              }
            }}
          />
        </label>
        {file && (
          <p className="note">
            {file.name}
            <button type="button" className="ghost" onClick={() => setFile(null)}>Remove</button>
          </p>
        )}
        <button className="primary" disabled={busy} onClick={() => share(false)}>{editing ? "Save changes" : "Share status"}</button>
        <button className="ghost" disabled={busy} onClick={() => { setComposing(false); setEditing(null); setHits(null); }}>Cancel</button>
      </section>}
      {hits && (
        <div className="sheet">
          <div className="panel">
            <h3>Guardian</h3>
            {hits.map((h, i) => (
              <p className="reason" key={i}>{h.reason}</p>
            ))}
            <p className="note">Hits are not stored. This status has not been shared.</p>
            <div className="actions">
              <button onClick={() => setHits(null)}>Cancel</button>
              <button className="go" onClick={() => share(true)}>Share anyway</button>
            </div>
          </div>
        </div>
      )}
      {own.length > 0 && <section><h3>Your status</h3>{own.map(statusRow)}</section>}
      <section><h3>Recent updates</h3>
        {others.filter((s) => !viewed.has(statusKey(s))).map(statusRow)}
        {!others.some((s) => !viewed.has(statusKey(s))) && <p className="note">No new updates.</p>}
      </section>
      {others.some((s) => viewed.has(statusKey(s))) && <section><h3>Viewed updates</h3>{others.filter((s) => viewed.has(statusKey(s))).map(statusRow)}</section>}
      {selected && <div className="sheet" onKeyDown={(e) => { if (e.key === "Escape") setOpened(null); }}>
        <article className="panel status-viewer" role="dialog" aria-modal="true" aria-label={`Status from ${selected.fromName}`}>
          <div className="pane-heading"><h3>{selected.fromName}</h3><button autoFocus className="ghost" onClick={() => setOpened(null)}>Close</button></div>
          {selected.text && <p>{selected.text}</p>}
          {selected.attachmentId && <HeldMedia id={selected.attachmentId} mime={selected.mime} name={selected.name} />}
          {selected.fromMailbox === snap.identity.mailboxId && <div className="actions">
            <button className="ghost" onClick={() => {
              setEditing(selected.id); setText(selected.text ?? ""); setFile(null); setComposing(true); setOpened(null);
            }}>Edit status</button>
            <button className="ghost" onClick={() => {
              if (!window.confirm("Delete this status?")) return;
              setOpened(null);
              void rt.deleteStatus(selected.id).catch((e: Error) => setErr(e.message));
            }}>Delete status</button>
          </div>}
        </article>
      </div>}
    </div>
  );
}

function HeldMedia({ id, mime, name }: { id: string; mime?: string; name?: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let dead = false;
    let revoke = "";
    void rt.vault.getAttachment(id).then((att) => {
      if (!att || dead) return;
      revoke = URL.createObjectURL(new Blob([att.bytes.slice().buffer], { type: att.mime || mime || "" }));
      setUrl(revoke);
    });
    return () => {
      dead = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [id, mime]);
  if (!url) return <p className="note">{name || "Media"}</p>;
  if ((mime || "").startsWith("video/")) return <video className="status-media" controls src={url} />;
  if ((mime || "").startsWith("audio/")) return <audio controls src={url} />;
  if ((mime || "").startsWith("image/") || !mime) return <img className="status-media" src={url} alt="" />;
  return <p className="note">{name || "File"}</p>;
}

function lockChoices(current: number): [number, string][] {
  const choices: [number, string][] = [
    [0, "Never"],
    [60, "60 seconds"],
    [300, "5 minutes"],
    [900, "15 minutes"],
    [3600, "1 hour"],
  ];
  if (!choices.some(([sec]) => sec === current)) choices.push([current, `${current} seconds`]);
  return choices;
}

function SettingsPane({ slide, onSlide, onErased }: { slide: number; onSlide: (i: number) => void; onErased: () => void }) {
  const snap = rt.snap!;
  const s = snap.settings;
  const [pass, setPass] = useState("");
  const [handle, setHandle] = useState(s.handle ?? "");
  const [impPass, setImpPass] = useState("");
  const [impPin, setImpPin] = useState("");
  const [impErr, setImpErr] = useState("");
  return (
    <div className="settings">
      <SlideTabs label="You" labels={YOU_SLIDES} index={slide} onIndex={onSlide}>
        <section>
          <p>{snap.identity.displayName}</p>
          <p className="note">Profile {profileName()}</p>
          <MeCard compact />
          <p className="note">Mailbox {snap.identity.mailboxId}</p>
          <p className="note">
            This page is the invite web vault. The charter vault is the APK:{" "}
            <a href="/hashes.html">download + hashes (T6)</a>
          </p>
          <p className="note">
            <button type="button" className="ghost" onClick={() => onSlide(4)}>Features</button>
          </p>
        </section>
        <section>
          <div id="handle-control">
            <h3>Bleep handle</h3>
            <p className="note">Other accounts can find your published handle. You can change or remove it here.</p>
            <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="lebo" />
            <button className="primary" onClick={() => void rt.publishHandle(handle)}>Publish handle</button>
            {s.handle && <button className="ghost" onClick={() => void rt.unpublishHandle().then(() => setHandle(""))}>Remove handle</button>}
          </div>
          {s.confirmNote && <p id="confirm-note" className="note">{s.confirmNote}</p>}
          {s.accountEmail && (
            <>
              <AccountDevices />
              <AccountPassword />
              <CloseMailbox onErased={onErased} />
            </>
          )}
          <AccountPin />
        </section>
        <section>
          <div>
            <h3>On-device checks</h3>
            <p className="note">On-device. Off / warn / strict. Default warn. Hits are not a dossier.</p>
            <div className="toggle">
              <span>Mode</span>
              <select
                value={s.guardianMode}
                onChange={(e) => { s.guardianMode = e.target.value as typeof s.guardianMode; rt.bump(); }}
                style={{ background: "var(--ink)", color: "var(--text)", border: "1px solid var(--rule)", padding: 6 }}
              >
                <option value="off">off</option>
                <option value="warn">warn</option>
                <option value="strict">strict</option>
              </select>
            </div>
          </div>
          <div>
            <h3>Background notice</h3>
            <p className="note">The notice says Bleep. It does not include the message or the sender. The browser push service can see that a notice was sent. This box sends notices only after a push key is set. A call rings on the phone while Bleep is listening. It does not ring after the app is stopped.</p>
            <p className="note">Alert sound plays on this page. It does not say who sent the message.</p>
            {rt.alertBlocked && <p className="note">This browser plays the alert after you tap the page.</p>}
            <label className="toggle">
              <span>Alert sound</span>
              <input
                type="checkbox"
                aria-label="Alert sound"
                checked={rt.snap?.alertSound !== false}
                onChange={(e) => {
                  if (!rt.snap) return;
                  rt.snap.alertSound = e.target.checked;
                  rt.bump();
                }}
              />
            </label>
            <p className="note">Quiet hours mute the phone notice, the ring, and the alert on this page. Messages still arrive. These hours stay on this device. The website notice still arrives if this browser allowed it, because the box does not learn the hours.</p>
            <label>Quiet from <input type="time" aria-label="Quiet from" value={clockOfMinutes(rt.snap?.quietStartMin)} onChange={(e) => { if (!rt.snap) return; rt.snap.quietStartMin = minutesOfClock(e.target.value); rt.bump(); }} /></label>
            <label> until <input type="time" aria-label="Quiet until" value={clockOfMinutes(rt.snap?.quietEndMin)} onChange={(e) => { if (!rt.snap) return; rt.snap.quietEndMin = minutesOfClock(e.target.value); rt.bump(); }} /></label>
            <button type="button" className="ghost" onClick={() => void rt.enablePush().then((note) => alert(note)).catch((e) => alert((e as Error).message))}>
              Notify this browser
            </button>
          </div>
          <div id="lock-timer">
            <h3>Lock & data</h3>
            <div className="toggle">
              <span>Auto-lock</span>
              <select
                aria-label="Auto-lock"
                value={s.autoLockSec}
                onChange={(e) => { s.autoLockSec = Number(e.target.value); rt.bump(); rt.touch(); }}
              >
                {lockChoices(s.autoLockSec).map(([sec, label]) => (
                  <option key={sec} value={sec}>{label}</option>
                ))}
              </select>
            </div>
            <div className="toggle">
              <span>Low Data</span>
              <input type="checkbox" checked={s.lowData} onChange={(e) => { s.lowData = e.target.checked; rt.bump(); }} />
            </div>
            <p className="note">Low Data keeps auto-download off on mobile-shaped viewports. Proud, not hidden.</p>
          </div>
        </section>
        <section>
          <h3>Export</h3>
          <p className="note">Forced passphrase. Chambers omitted unless unlocked and selected. No auto cloud backup.</p>
          <input type="password" placeholder="passphrase 8+" value={pass} onChange={(e) => setPass(e.target.value)} />
          <button
            className="primary"
            onClick={async () => {
              const blob = await rt.vault.exportBlob(pass, snap);
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = "bleep-export.json";
              a.click();
            }}
          >
            Download encrypted export
          </button>
          <p className="note" style={{ marginTop: 12 }}>Restore on this profile (Loop 3). Chambers ride along only if they were in the file.</p>
          <input type="password" placeholder="export passphrase" value={impPass} onChange={(e) => setImpPass(e.target.value)} />
          <input type="password" placeholder="new Bleep lock PIN" value={impPin} onChange={(e) => setImpPin(e.target.value)} />
          <label className="ghost" style={{ display: "inline-block", marginTop: 8 }}>
            Choose export file
            <input
              type="file"
              accept="application/json"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setImpErr("");
                try {
                  await rt.restoreFromExport(await f.text(), impPass, impPin);
                } catch (err) {
                  setImpErr((err as Error).message);
                }
              }}
            />
          </label>
          {impErr && <p className="warn">{impErr}</p>}
        </section>
        <section>
          <h3>Honesty</h3>
          <p className="note">
            We do not claim screenshot-proof, military-grade, or above-the-law.
            A compelled operator of this relay yields sealed blobs, the account email, published handles, and the sealed history ciphertext. Reading history still takes the key on a device that already holds it.
          </p>
          <Features />
        </section>
        <section id="erase-device">
          <h3>Danger</h3>
          <p className="note">Erase this device wipes this browser. The mailbox stays for your other devices. A device that never comes back keeps its local files.</p>
          <button className="ghost" onClick={() => void rt.eraseDevice().then(onErased)}>Erase this device</button>
        </section>
      </SlideTabs>
    </div>
  );
}

function RestoreDevice({ account, pin, onDone, onCancel }: {
  account: Awaited<ReturnType<typeof rt.authenticateSignIn>>;
  pin: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const restoreAccount = useMemo(() => ({ ...account, account_token: token || account.account_token }), [account, token]);
  if (!account.restore_otp_required || token) {
    return <LinkDevice account={restoreAccount} initialPin={pin} onDone={onDone} onCancel={onCancel} />;
  }
  const perform = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="screen invite-screen"><form className="signin-panel card" onSubmit={(event) => {
    event.preventDefault();
    if (!busy && sent && /^[0-9]{6}$/.test(code)) void perform(async () => {
      const result = await api.verifyRestoreCode(account.account_token, code);
      setCode(""); setToken(result.account_token);
    });
  }}>
    <h1>Use my existing mailbox</h1>
    <p className="note">Verify your email, then approve this device or use your saved recovery key.</p>
    {sent && <><p role="status">We sent a code to {account.email}.</p>
      <label>Verification code <input inputMode="numeric" autoComplete="one-time-code" value={code}
        onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 6))} /></label>
      <button className="primary" disabled={busy || code.length !== 6}>Verify code</button></>}
    <button type="button" className="ghost" disabled={busy} onClick={() => void perform(async () => {
      await api.sendRestoreCode(account.account_token); setSent(true); setCode("");
    })}>{sent ? "Resend code" : "Email me a code"}</button>
    <button type="button" className="ghost" onClick={onCancel}>Back to sign in</button>
    {error && <p role="alert" className="warn">{error}</p>}
  </form></div>;
}

function LinkDevice({ account, initialPin, onDone, onCancel }: {
  account: Awaited<ReturnType<typeof rt.authenticateSignIn>>;
  initialPin: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [qr, setQr] = useState("");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState(initialPin);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [backup, setBackup] = useState<File | null>(null);
  const [recoveryBackup, setRecoveryBackup] = useState<VaultBackup | null>(null);
  const [showPasskey, setShowPasskey] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [freshStart, setFreshStart] = useState(false);
  const [freshName, setFreshName] = useState("");
  const [freshPassword, setFreshPassword] = useState("");
  const [freshConfirmation, setFreshConfirmation] = useState("");
  const [approved, setApproved] = useState<{
    link: { id: string; mailbox: string; key: string };
    secret: Uint8Array; identityKey: string; transfer: string;
  } | null>(null);
  useEffect(() => {
    let current = true;
    void api.vaultBackup(account.account_token).then((result: { backup: VaultBackup | null }) => {
      if (current) setRecoveryBackup(result.backup);
    }).catch(() => {});
    return () => { current = false; };
  }, [account]);
  useEffect(() => {
    let stopped = false;
    let id: string | undefined;
    let timer: number | undefined;
    const discard = () => { if (id) void api.deleteDeviceLink(account.account_token, id).catch(() => {}); };
    const run = async () => {
      const pair = freshX();
      const key = b64e(pair.pk);
      const created = await api.createDeviceLink(account.account_token, key) as { id: string; mailbox_id: string; identity_key: string };
      id = created.id;
      if (stopped) { discard(); return; }
      const link = { id, mailbox: created.mailbox_id, key };
      const value = `BLEEP-LINK1:${id}:${link.mailbox}:${key}`;
      const image = await QRCode.toDataURL(value);
      if (stopped) return;
      setQr(image);
      setCode(value);
      const poll = async () => {
        const result = await api.deviceLink(account.account_token, link.id) as { transfer: string | null };
        if (stopped) return;
        if (result.transfer) setApproved({ link, secret: pair.sk, identityKey: created.identity_key, transfer: result.transfer });
        else timer = window.setTimeout(() => void poll().catch(fail), 2000);
      };
      await poll();
    };
    const fail = (reason: Error) => { if (!stopped) setError(reason.message); };
    void run().catch(fail);
    return () => { stopped = true; window.clearTimeout(timer); discard(); };
  }, [account, retry]);
  return (
    <div className="screen invite-screen">
      <div className="signin-panel card">
        <h1>{freshStart ? "Start fresh" : approved ? "Device approved" : "Link existing vault"}</h1>
        {freshStart ? (
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (busy || freshConfirmation !== "START FRESH") return;
            setBusy(true);
            setError("");
            try {
              await rt.startFresh(account, freshPassword, freshConfirmation, pin, freshName);
              onDone();
            } catch (ex) {
              setError((ex as Error).message);
            } finally {
              setFreshPassword("");
              setBusy(false);
            }
          }}>
            <p className="warn">This permanently deletes the old mailbox’s shared history and pending messages, and disconnects linked devices. Your account stays the same, but contacts will need to add your new Bleep ID.</p>
            <label>Display name <input value={freshName} maxLength={40} required onChange={(e) => setFreshName(e.target.value)} /></label>
            <label>Account password <input type="password" autoComplete="current-password" value={freshPassword} minLength={8} required onChange={(e) => setFreshPassword(e.target.value)} /></label>
            <label>New vault PIN <input type="password" value={pin} minLength={4} required onChange={(e) => setPin(e.target.value)} /></label>
            <label>Type START FRESH <input value={freshConfirmation} required onChange={(e) => setFreshConfirmation(e.target.value)} /></label>
            <button className="primary" disabled={busy || freshConfirmation !== "START FRESH"}>{busy ? "Creating vault…" : "Replace my mailbox"}</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => {
              setFreshStart(false);
              setFreshPassword("");
              setFreshConfirmation("");
              setPin("");
              setError("");
            }}>Back to device linking</button>
          </form>
        ) : approved ? (
          <form onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              await rt.finishLinkedSignIn(account, pin, approved.link, approved.secret, approved.identityKey, approved.transfer);
              onDone();
            } catch (ex) {
              setError((ex as Error).message);
            } finally {
              setBusy(false);
            }
          }}>
            <label>Vault PIN <input type="password" value={pin} minLength={4} required onChange={(e) => setPin(e.target.value)} /></label>
            <button className="primary" disabled={busy}>{busy ? "Linking and syncing…" : "Link and sync vault"}</button>
          </form>
        ) : (
          <>
            {recoveryBackup && (recoveryBackup.credential_id === RECOVERY_KEY_KIND || canUseRecoveryPasskey()) && (
              <section>
                <button type="button" className="primary" disabled={busy} onClick={() => { setShowPasskey(!showPasskey); setError(""); }}>
                  {recoveryBackup.credential_id === RECOVERY_KEY_KIND ? "Recover with a recovery key" : "Recover with passkey"}
                </button>
                {showPasskey && <form onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  setBusy(true);
                  setError("");
                  try {
                    await rt.finishSignInWithPasskey(account, recoveryBackup, pin,
                      recoveryBackup.credential_id === RECOVERY_KEY_KIND ? recoveryKey : undefined);
                    onDone();
                  } catch (ex) {
                    setError((ex as Error).message || "Could not open your backup.");
                  } finally {
                    setRecoveryKey("");
                    setBusy(false);
                  }
                }}>
                  {recoveryBackup.credential_id === RECOVERY_KEY_KIND && <label>Recovery key <input type="password" autoComplete="off" spellCheck={false} required value={recoveryKey} onChange={(e) => setRecoveryKey(e.target.value)} /></label>}
                  <label>New vault PIN <input type="password" value={pin} minLength={4} required onChange={(e) => setPin(e.target.value)} /></label>
                  <button className="ghost" disabled={busy}>{busy ? "Opening backup…" : "Open backed-up chats"}</button>
                </form>}
              </section>
            )}
            <p>On an unlocked Bleep device, go to You → Devices → Link a device.</p>
            {qr && <img src={qr} alt="Device pairing QR code" width={220} height={220} />}
            {code && <button type="button" className="ghost" onClick={() => void navigator.clipboard.writeText(code).catch(() => setError("Could not copy the link code."))}>Copy link code</button>}
            <details>
              <summary>Use an encrypted export</summary>
              <form onSubmit={async (e) => {
                e.preventDefault();
                if (!backup || busy) return;
                setBusy(true);
                setError("");
                try {
                  await rt.finishSignInFromExport(account, await backup.text(), passphrase, pin);
                  onDone();
                } catch (ex) {
                  setError((ex as Error).message);
                } finally {
                  setBusy(false);
                }
              }}>
                <label>Encrypted export <input type="file" accept="application/json,.json" required onChange={(e) => setBackup(e.target.files?.[0] ?? null)} /></label>
                <label>Export passphrase <input type="password" value={passphrase} required onChange={(e) => setPassphrase(e.target.value)} /></label>
                <label>New vault PIN <input type="password" value={pin} minLength={4} required onChange={(e) => setPin(e.target.value)} /></label>
                <button className="ghost" disabled={busy}>Open shared chats</button>
              </form>
            </details>
            <p className="note">Without an enrolled device or an encrypted export, your existing chats cannot be opened here.</p>
            <button type="button" className="ghost" disabled={busy} onClick={() => { setError(""); setPin(""); setFreshStart(true); }}>Start fresh</button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {error && !freshStart && <button type="button" className="ghost" disabled={busy} onClick={() => { setError(""); setQr(""); setCode(""); setApproved(null); setRetry(retry + 1); }}>New link</button>}
        <button type="button" className="ghost" disabled={busy} onClick={onCancel}>Back to sign in</button>
      </div>
    </div>
  );
}

function LinkQrCamera({ onRead }: { onRead: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const view = video.current;
        if (stopped || !view || !ctx) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        view.srcObject = stream;
        await view.play();
        if (stopped) return;
        timer = window.setInterval(() => {
          if (view.readyState < 2 || !view.videoWidth) return;
          const scale = Math.min(1, 640 / view.videoWidth);
          canvas.width = Math.max(1, Math.round(view.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(view.videoHeight * scale));
          ctx.drawImage(view, 0, 0, canvas.width, canvas.height);
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const qr = jsQR(image.data, image.width, image.height);
          if (qr?.data.startsWith("BLEEP-LINK1:")) onRead(qr.data);
        }, 450);
      } catch {
        stream?.getTracks().forEach((track) => track.stop());
        if (!stopped) setError("Camera unavailable. Use a QR image or paste the link code.");
      }
    })();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onRead]);
  return error ? <p role="alert">{error}</p> : <video ref={video} width="240" style={{ maxWidth: "100%" }} muted playsInline />;
}

function PasskeyRecovery() {
  const [ready, setReady] = useState<boolean | null>(null);
  const [keyAllowed, setKeyAllowed] = useState(false);
  const [keyMethod, setKeyMethod] = useState(false);
  const [version, setVersion] = useState<string | undefined>();
  const [newKey, setNewKey] = useState("");
  const [keyCheck, setKeyCheck] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const token = rt.token;
    if (token) void api.vaultBackupStatus(token).then((result: { ready: boolean; allows_recovery_key?: boolean; method?: string; version?: string }) => {
      setReady(result.ready);
      setKeyAllowed(!!result.allows_recovery_key);
      setKeyMethod(result.method === "recovery-key");
      setVersion(result.version ?? undefined);
    })
      .catch(() => setError("Could not check your recovery backup."));
  }, []);
  return (
    <section>
      <h3>Vault recovery</h3>
      <p className="note">{ready === true ? `Your encrypted backup is ready. Sign in on a new device and recover with ${keyMethod ? "your recovery key" : "your passkey"}.` : "Set up an encrypted backup for use when you don’t have another unlocked device."}</p>
      {ready !== null && keyAllowed && (!ready || version) && <details onToggle={(e) => {
        if (!e.currentTarget.open) { setNewKey(""); setKeyCheck(""); }
      }}>
        <summary>{ready ? "Replace backup with a new recovery key" : "Set up a recovery key"}</summary>
        {!newKey ? <button className="ghost" type="button" onClick={() => setNewKey(makeVaultRecoveryKey())}>Generate recovery key</button> :
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (busy || keyCheck.trim() !== newKey) return;
            setBusy(true);
            setError("");
            try {
              const next = await rt.enableRecoveryKey(pin, newKey, version);
              setKeyMethod(true); setReady(true); setNewKey(""); setKeyCheck("");
              setVersion(next);
            }
            catch (ex) { setError((ex as Error).message); }
            finally { setPin(""); setBusy(false); }
          }}>
            <p className="note">Save this key in a password manager or on paper. Anyone who has the key and can sign in to your account can open your vault.</p>
            {ready && <p className="warn">Saving a new key replaces your current recovery method. Keep the current method until the new backup is saved.</p>}
            <code style={{ overflowWrap: "anywhere" }}>{newKey}</code>
            <label>Re-enter the saved key <input autoComplete="off" type="password" required value={keyCheck} onChange={(e) => setKeyCheck(e.target.value)} /></label>
            <label>Vault PIN <input type="password" minLength={4} required value={pin} onChange={(e) => setPin(e.target.value)} /></label>
            <button className="ghost" disabled={busy || keyCheck.trim() !== newKey}>Verify and save backup</button>
          </form>}
      </details>}
      {ready !== null && (ready || canUseRecoveryPasskey()) && <details>
        <summary>{ready ? "Remove recovery backup" : "Set up recovery"}</summary>
        <form onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            if (ready) await rt.disablePasskeyRecovery(pin);
            else await rt.enablePasskeyRecovery(pin);
            setReady(!ready);
            if (ready) setVersion(undefined);
          } catch (ex) {
            setError((ex as Error).message || "Recovery setup could not be completed.");
          } finally {
            setPin("");
            setBusy(false);
          }
        }}>
          <p className="note">{ready ? "Removing this backup disables passkey recovery until you set it up again." : "Bleep will ask you to create a passkey and check that it can reopen the backup."}</p>
          <label>Vault PIN <input type="password" value={pin} minLength={4} required onChange={(e) => setPin(e.target.value)} /></label>
          <button className="ghost" disabled={busy}>{busy ? "Working…" : ready ? "Remove backup" : "Create and verify backup"}</button>
        </form>
      </details>}
      {ready === false && !canUseRecoveryPasskey() && <p className="note">This browser does not support passkey recovery.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function AccountDevices() {
  const [rows, setRows] = useState<{ device_id: string; label: string; created_band: string; revoked: boolean; erase_requested: boolean; this_device: boolean }[]>([]);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [linkCode, setLinkCode] = useState("");
  const [linkPin, setLinkPin] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkCamera, setLinkCamera] = useState(false);
  const readLink = useMemo(() => (code: string) => {
    setLinkCode(code);
    setLinkCamera(false);
    setErr("");
  }, []);
  const load = () => {
    void rt.listDevices().then(setRows).catch((e) => setErr((e as Error).message));
  };
  useEffect(load, []);
  return (
    <section id="device-list">
      <h3>Devices</h3>
      <PasskeyRecovery />
      <details onToggle={(e) => { if (!e.currentTarget.open) setLinkCamera(false); }}>
        <summary>Link a device</summary>
        <form onSubmit={async (e) => {
          e.preventDefault();
          setErr("");
          setNote("");
          setLinkBusy(true);
          try {
            await rt.approveLink(linkCode, linkPin);
            setLinkCode("");
            setNote("Device approved. Continue on the new device.");
          } catch (ex) {
            setErr((ex as Error).message);
          } finally {
            setLinkPin("");
            setLinkBusy(false);
          }
        }}>
          <label>Link code <input value={linkCode} required onChange={(e) => setLinkCode(e.target.value)} /></label>
          <button type="button" className="ghost" onClick={() => setLinkCamera(!linkCamera)}>{linkCamera ? "Close camera" : "Scan QR code"}</button>
          {linkCamera && <LinkQrCamera onRead={readLink} />}
          <label>Read QR image <input type="file" accept="image/*" onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              const image = await createImageBitmap(file);
              try {
                const canvas = document.createElement("canvas");
                const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
                canvas.width = Math.max(1, Math.round(image.width * scale));
                canvas.height = Math.max(1, Math.round(image.height * scale));
                const ctx = canvas.getContext("2d");
                if (!ctx) throw new Error();
                ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const qr = jsQR(pixels.data, pixels.width, pixels.height);
                if (!qr) throw new Error();
                setLinkCode(qr.data);
                setErr("");
              } finally {
                image.close();
              }
            } catch {
              setErr("Could not read the QR image. Paste the link code instead.");
            }
          }} /></label>
          <label>Vault PIN <input type="password" value={linkPin} required onChange={(e) => setLinkPin(e.target.value)} /></label>
          <button className="ghost" disabled={linkBusy}>Approve device</button>
        </form>
      </details>
      <p className="note">Signed in as {rt.snap?.settings.accountEmail}. Erase marks that device. The wipe runs the next time it contacts this box. A device that never comes back keeps its local files.</p>
      <p className="note">Thread text is one sealed blob. File bytes are separate sealed rows. A Chamber uses its own PIN and is not inside that blob.</p>
      {rows.map((d) => (
        <div key={d.device_id} className="toggle">
          <span>
            {d.label} · {d.created_band}
            {d.this_device ? " · this browser" : ""}
            {d.revoked ? " · revoked" : ""}
            {d.erase_requested ? " · erase waiting" : ""}
          </span>
          {!d.this_device && !d.revoked && (
            <span>
              <button className="ghost" onClick={async () => { await rt.revokeRemote(d.device_id); load(); }}>Revoke</button>
              <button className="ghost" onClick={async () => { await rt.eraseRemote(d.device_id); setNote("Erase is waiting for that device's next contact."); load(); }}>Erase</button>
            </span>
          )}
        </div>
      ))}
      {note && <p className="note">{note}</p>}
      {err && <p className="warn">{err}</p>}
    </section>
  );
}

function CloseMailbox({ onErased }: { onErased: () => void }) {
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  return (
    <section id="close-mailbox">
      <h3>Close this mailbox</h3>
      <p className="note">Every device loses this mailbox. The email can be used for a new account. This does not only wipe this browser.</p>
      <input type="password" placeholder="Current password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button
        className="ghost"
        onClick={async () => {
          setErr("");
          try {
            await rt.closeAccount(password);
            onErased();
          } catch (ex) {
            const msg = (ex as Error).message || "";
            setErr(msg.includes("Email or password") ? "Email or password is wrong." : msg);
          }
        }}
      >
        Close this mailbox
      </button>
      {err && <p className="warn">{err}</p>}
    </section>
  );
}

function AccountPassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  return (
    <section>
      <h3>Password</h3>
      <p className="note">This changes the login. It does not open messages.</p>
      <input type="password" placeholder="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      <input type="password" placeholder="New password" value={next} onChange={(e) => setNext(e.target.value)} />
      <button
        className="primary"
        onClick={async () => {
          setErr("");
          setNote("");
          try {
            if (next.length < 8) throw new Error("Password should be 8 characters or more.");
            await rt.changeAccountPassword(current, next);
            setCurrent("");
            setNext("");
            setNote("Password updated.");
          } catch (e) {
            setErr((e as Error).message);
          }
        }}
      >
        Change password
      </button>
      {note && <p className="note">{note}</p>}
      {err && <p className="warn">{err}</p>}
    </section>
  );
}

function AccountPin() {
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  return (
    <section>
      <h3>Bleep lock PIN</h3>
      <p className="note">The PIN wraps this browser vault. It is not the account password.</p>
      <input type="password" placeholder="New PIN" value={next} onChange={(e) => setNext(e.target.value)} />
      <input type="password" placeholder="New PIN again" value={again} onChange={(e) => setAgain(e.target.value)} />
      <button
        className="primary"
        onClick={async () => {
          setErr("");
          setNote("");
          try {
            if (next.length < 4) throw new Error("PIN should be 4 characters or more.");
            if (next !== again) throw new Error("PINs do not match.");
            await rt.vault.rewrap(next, rt.snap!);
            setNext("");
            setAgain("");
            setNote("PIN updated on this browser.");
          } catch (e) {
            setErr((e as Error).message);
          }
        }}
      >
        Change PIN
      </button>
      {note && <p className="note">{note}</p>}
      {err && <p className="warn">{err}</p>}
    </section>
  );
}

function NewGroup({ onClose, onCreated }: { onClose: () => void; onCreated: (threadId: string) => void }) {
  const snap = rt.snap!;
  const accepted = Object.values(snap.peers).filter((p) => p.accepted && !p.blocked);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState("");
  return (
    <div className="sheet" onClick={onClose}>
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <h3>Small group</h3>
        <p className="reason">v1 cap stays small. Join is explicit — nobody is silent-added. Relays still do not store a member list.</p>
        <label>Name</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Family" />
        {accepted.length === 0 && <p className="note">Accept someone first, then invite them.</p>}
        {accepted.map((p) => (
          <label key={p.mailboxId} className="toggle">
            <span>{p.displayName}</span>
            <input
              type="checkbox"
              checked={Boolean(picked[p.mailboxId])}
              onChange={(e) => setPicked({ ...picked, [p.mailboxId]: e.target.checked })}
            />
          </label>
        ))}
        {err && <p className="warn">{err}</p>}
        <div className="actions">
          <button onClick={onClose}>Cancel</button>
          <button
            className="go"
            onClick={async () => {
              try {
                const ids = Object.keys(picked).filter((k) => picked[k]);
                if (!name.trim() || !ids.length) throw new Error("Name and at least one member.");
                const threadId = await rt.createGroup(name.trim(), ids);
                onCreated(threadId);
                onClose();
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          >
            Send invites
          </button>
        </div>
      </div>
    </div>
  );
}

function AddPerson({ onClose, onGroup, onSent }: { onClose: () => void; onGroup: () => void; onSent: (threadId: string) => void }) {
  const [code, setCode] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ handle: string }[]>([]);
  const [hello, setHello] = useState("Sawubona — request to message.");
  const [err, setErr] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer = 0;
    let dead = false;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (dead) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (video.current) {
          video.current.srcObject = stream;
          await video.current.play();
        }
        const scan = () => {
          const v = video.current;
          if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
          const scale = Math.min(1, 320 / v.videoWidth);
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(v.videoWidth * scale));
          c.height = Math.max(1, Math.round(v.videoHeight * scale));
          const ctx = c.getContext("2d");
          if (!ctx) return;
          ctx.drawImage(v, 0, 0, c.width, c.height);
          const img = ctx.getImageData(0, 0, c.width, c.height);
          const qr = jsQR(img.data, img.width, img.height);
          if (qr) setCode(qr.data);
        };
        const loop = () => {
          if (dead) return;
          scan();
          timer = window.setTimeout(loop, 700);
        };
        if (!dead) timer = window.setTimeout(loop, 700);
      } catch {
        /* camera optional */
      }
    })();
    return () => {
      dead = true;
      stream?.getTracks().forEach((t) => t.stop());
      if (timer) window.clearTimeout(timer);
    };
  }, []);
  return (
    <div className="sheet" onClick={onClose}>
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <h3>Add by Bleep ID or handle</h3>
        <p className="reason">No address-book upload. Paste an eight-character Bleep ID, scan a QR, or type a published handle. Email is not searchable.</p>
        <video ref={video} style={{ width: "100%", borderRadius: 8, background: "#000" }} muted playsInline />
        <label>Published handle</label>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="two or more letters" />
        <button
          type="button"
          onClick={async () => {
            setErr("");
            try {
              const rows = await rt.searchDirectory(query);
              setHits(rows);
              if (query.trim().length >= 2 && rows.length === 0) setErr("No published handle with that prefix.");
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          Search handles
        </button>
        {hits.map((h) => (
          <button key={h.handle} type="button" onClick={() => setCode("@" + h.handle)}>@{h.handle}</button>
        ))}
        <p className="note">A hit is a published handle. Email is not searchable.</p>
        <label>Bleep ID or handle</label>
        <textarea value={code} onChange={(e) => setCode(e.target.value)} rows={2} placeholder="K7M2-PQ9X or @lebo" style={{ width: "100%", background: "var(--ink)", border: "1px solid var(--rule)", borderRadius: 8, padding: 8 }} />
        <label>First message (they will see a request)</label>
        <input value={hello} onChange={(e) => setHello(e.target.value)} />
        {err && <p className="warn">{err}</p>}
        <div className="actions">
          <button onClick={onClose}>Cancel</button>
          <button onClick={onGroup}>New group</button>
          <button
            className="go"
            onClick={async () => {
              try {
                const peer = await rt.addByCode(code.trim());
                const threadId = await rt.sendRequest(peer, hello);
                onSent(threadId);
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          >
            Send request
          </button>
        </div>
      </div>
    </div>
  );
}

function GuardianSheet({
  hits,
  peerName,
  verified,
  onCancel,
  onRemove,
  onSendAnyway,
}: {
  hits: Hit[];
  peerName: string;
  verified: boolean;
  onCancel: () => void;
  onRemove: () => void;
  onSendAnyway: (strip: boolean) => void;
}) {
  const two = hits.some((h) => h.otpTwoTap);
  const [armed, setArmed] = useState(!two);
  const canStrip = hits.some((h) => h.strip === "exif");
  return (
    <div className="sheet">
      <div className="panel">
        <h3>Guardian</h3>
        <p className="note">{peerName} · safety number {verified ? "verified" : "unverified"}</p>
        {hits.map((h, i) => (
          <p className="reason" key={i}>{h.reason}</p>
        ))}
        <p className="note">Hits are not stored. Public Bleep never sees this sheet.</p>
        <div className="actions">
          <button onClick={onCancel}>Cancel</button>
          {canStrip && <button onClick={() => onSendAnyway(false)}>Send with location</button>}
          <button
            className="go"
            onClick={() => {
              if (!armed) {
                setArmed(true);
                return;
              }
              onSendAnyway(canStrip);
            }}
          >
            {!armed ? "Tap again to send anyway" : canStrip ? "Send without location" : "Send anyway"}
          </button>
        </div>
      </div>
    </div>
  );
}

function fmtTime(t: number): string {
  const d = new Date(t);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
