import { useEffect, useRef, useState, type FormEvent } from "react";
import { iceServers } from "../calls/ice";
import { api } from "../net/api";
import { navigate } from "../site/router";
import { BleepLogo } from "./BleepLogo";

type Broadcast = {
  id: string; title: string; channel: string; category: string; state: string;
  replay: string; playback: string | null; mine: boolean; can_moderate: boolean; following?: boolean;
};
type Ingest = { id: string; key: string; rtmps: string; whip: string; whip_token: string };
type Chat = { id: string; handle: string; text: string };
type Report = { id: string; broadcast_id: string; chat_id: string | null; reason: string };
const categories = ["gaming", "music", "sports", "talk", "creative", "other"];

function Player({ url, title }: { url: string; title: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const element = video.current!;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    setError(false);
    if (url.endsWith(".m3u8") && !element.canPlayType("application/vnd.apple.mpegurl")) {
      void import("hls.js").then(({ default: Hls }) => {
        if (disposed) return;
        if (!Hls.isSupported()) { setError(true); return; }
        const hls = new Hls({ liveSyncDurationCount: 2 });
        cleanup = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) setError(true); });
        hls.loadSource(url);
        hls.attachMedia(element);
      }).catch(() => setError(true));
    } else element.src = url;
    return () => { disposed = true; cleanup?.(); element.removeAttribute("src"); element.load(); };
  }, [url]);
  return <><video ref={video} aria-label={title} controls autoPlay muted playsInline onError={() => setError(true)} />
    {error && <p role="status">Playback is unavailable. Reload the stream to retry.</p>}</>;
}

async function publishCamera(ingest: Ingest, stream: MediaStream, peer: RTCPeerConnection, signal: AbortSignal) {
  for (const track of stream.getTracks()) peer.addTransceiver(track, { direction: "sendonly", streams: [stream] });
  await peer.setLocalDescription(await peer.createOffer());
  if (peer.iceGatheringState !== "complete") await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", change);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const change = () => { if (peer.iceGatheringState === "complete") done(); };
    const timer = window.setTimeout(done, 4000);
    peer.addEventListener("icegatheringstatechange", change);
    signal.addEventListener("abort", done, { once: true });
  });
  const result = await fetch(ingest.whip, { method: "POST", signal,
    headers: { Authorization: "Bearer " + ingest.whip_token, "Content-Type": "application/sdp" },
    body: peer.localDescription?.sdp });
  if (!result.ok) throw new Error("The media host could not start the broadcast.");
  await peer.setRemoteDescription({ type: "answer", sdp: await result.text() });
}

function Studio({ token, onCreated }: { token: string; onCreated: (id: string) => void }) {
  const [source, setSource] = useState<"browser" | "obs">("browser");
  const [record, setRecord] = useState(false);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("gaming");
  const [input, setInput] = useState<Ingest>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const preview = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const peer = useRef<RTCPeerConnection | null>(null);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  function stopCamera() {
    pending.current?.abort();
    peer.current?.close();
    peer.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stopCamera(); };
  }, []);
  useEffect(() => {
    if (preview.current && stream.current) preview.current.srcObject = stream.current;
  }, [ready]);
  async function previewCamera() {
    setError(""); setBusy(true);
    try {
      if (!navigator.mediaDevices) throw new Error("Camera access requires a secure connection.");
      const camera = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: true });
      if (!mounted.current) { camera.getTracks().forEach((track) => track.stop()); return; }
      stream.current = camera;
      setReady(true);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(""); setBusy(true);
    let session: Ingest | undefined;
    try {
      session = await api.live(token, "/broadcasts", "POST", { source, title, category, record }) as Ingest;
      if (!mounted.current) { await api.live(token, "/broadcasts/" + session.id + "/end", "POST"); return; }
      if (source === "browser") {
        if (!stream.current) throw new Error("Preview your camera first.");
        const connection = new RTCPeerConnection({ iceServers: iceServers() });
        peer.current = connection;
        pending.current = new AbortController();
        await publishCamera(session, stream.current, connection, pending.current.signal);
      }
      setInput(session);
      onCreated(session.id);
    } catch (reason) {
      stopCamera();
      setReady(false);
      if (session) void api.live(token, "/broadcasts/" + session.id + "/end", "POST").catch(() => {});
      setError((reason as Error).message);
    } finally { setBusy(false); }
  }
  async function end() {
    if (!input) return;
    stopCamera();
    setReady(false); setBusy(true);
    try { await api.live(token, "/broadcasts/" + input.id + "/end", "POST"); setInput(undefined); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="live-panel">
    <h2>Creator studio</h2>
    {error && <p role="alert" className="warn">{error}</p>}
    {input ? <>
      <p role="status">Broadcast started. It appears in Live when video is ready.</p>
      {source === "obs" && <>
        <label>OBS server <input readOnly value={input.rtmps} /></label>
        <label>Stream key <input readOnly type="password" value={input.key} /></label>
        <button className="ghost" onClick={() => void navigator.clipboard.writeText(input.key).catch(() => setError("Could not copy the key."))}>Copy key</button>
        <button className="ghost" onClick={() => void api.live(token, "/broadcasts/" + input.id + "/rotate", "POST").then(setInput).catch((reason) => setError(reason.message))}>Rotate key</button>
      </>}
      <button className="primary" disabled={busy} onClick={() => void end()}>End stream</button>
    </> : <form className="live-form" onSubmit={(event) => void start(event)}>
      <label>Title <input required minLength={3} maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label>Category <select value={category} onChange={(event) => setCategory(event.target.value)}>
        {categories.map((item) => <option key={item}>{item}</option>)}
      </select></label>
      <label>Source <select value={source} onChange={(event) => {
        stopCamera(); setReady(false); setSource(event.target.value === "obs" ? "obs" : "browser");
      }}><option value="browser">Browser camera</option><option value="obs">OBS</option></select></label>
      <label className="live-check"><input type="checkbox" checked={record} onChange={(event) => setRecord(event.target.checked)} /> Record a private replay</label>
      <p className="note">Your live video and chat are public.</p>
      {source === "browser" && !ready && <button type="button" className="ghost" disabled={busy} onClick={() => void previewCamera()}>Preview camera and microphone</button>}
      <button className="primary" disabled={busy || (source === "browser" && !ready)}>{source === "obs" ? "Get OBS settings" : "Go live"}</button>
    </form>}
    {ready && <video ref={preview} autoPlay muted playsInline aria-label="Camera preview" />}
  </section>;
}

function Watch({ id, token }: { id: string; token?: string }) {
  const [item, setItem] = useState<Broadcast>();
  const [chat, setChat] = useState<Chat[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = "/broadcasts/" + id;
  const refresh = () => api.live(token, endpoint).then(setItem);
  useEffect(() => {
    let active = true;
    const update = () => void api.live(token, endpoint).then((value) => {
      if (active) { setItem(value); setError(""); }
    }).catch((failure) => {
      if (active) { setItem(undefined); setError(failure.message); }
    });
    update();
    const timer = window.setInterval(update, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [endpoint, token]);
  useEffect(() => {
    if (item?.state !== "live") return;
    let stopped = false;
    let retry: number;
    let socket: WebSocket;
    function connect() {
      socket = new WebSocket(api.liveChatUrl(id));
      socket.onmessage = (event) => {
        try { setChat(JSON.parse(event.data).items); } catch { setChat([]); }
      };
      socket.onclose = () => { if (!stopped) retry = window.setTimeout(connect, 3000); };
    }
    connect();
    return () => { stopped = true; window.clearTimeout(retry); socket.close(); };
  }, [id, item?.state]);
  const action = async (part: string, method: string, body?: unknown) => {
    setError("");
    try { await api.live(token, endpoint + part, method, body); await refresh(); }
    catch (failure) { setError((failure as Error).message); throw failure; }
  };
  const doAction = (part: string, method: string, body?: unknown) => void action(part, method, body).catch(() => {});
  function report(chat_id?: string) {
    const reason = window.prompt("Why are you reporting this?");
    if (reason?.trim()) void action("/report", "POST", { reason, chat_id }).then(() => setNotice("Report submitted.")).catch(() => {});
  }
  return <section className="live-watch">
    {error && <p role="alert" className="warn">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {item && <>
      <section className="live-panel">
        {item.playback ? <Player url={item.playback} title={item.title} /> : <p role="status">{item.state === "starting" ? "Waiting for video" : item.replay === "processing" ? "Processing replay" : "Broadcast ended"}</p>}
        <h2>{item.title}</h2>
        <p className="note">@{item.channel} · {item.category}</p>
        {token && !item.mine && <button className="ghost" onClick={() => doAction("/follow", item.following ? "DELETE" : "PUT")}>{item.following ? "Unfollow" : "Follow"}</button>}
        {token && <button className="ghost" onClick={() => report()}>Report broadcast</button>}
        {item.can_moderate && item.state !== "ended" && <button className="ghost" onClick={() => doAction("/end", "POST")}>End broadcast</button>}
        {item.mine && item.replay === "ready" && <button className="primary" onClick={() => doAction("/replay", "PUT")}>Publish replay</button>}
        {item.can_moderate && item.replay === "published" && <button className="ghost" onClick={() => doAction("/replay?unpublish=true", "PUT")}>Unpublish replay</button>}
        {item.can_moderate && ["ready", "published"].includes(item.replay) &&
          <button className="ghost" onClick={() => { if (window.confirm("Delete this replay?")) doAction("/replay", "DELETE"); }}>Delete replay</button>}
        <button className="ghost" onClick={() => {
          void navigator.clipboard.writeText(location.origin + "/live/" + id).then(() => setNotice("Link copied.")).catch(() => setError("Could not copy the link."));
        }}>Copy watch link</button>
      </section>
      {item.state === "live" && <aside className="live-panel">
        <h2>Live chat</h2>
        <ul className="live-chat" aria-label="Live messages">{chat.map((entry) => <li key={entry.id}>
          <strong>@{entry.handle}</strong> {entry.text}
          {token && <button className="ghost" onClick={() => report(entry.id)}>Report</button>}
          {item.can_moderate && <select aria-label={"Moderate @" + entry.handle} value="" onChange={(event) => {
            if (event.target.value) doAction("/chat/" + entry.id + "/moderate", "POST", { action: event.target.value });
          }}><option value="">Moderate</option><option value="remove">Remove message</option><option value="mute">Mute for 10 minutes</option><option value="ban">Ban from chat</option><option value="restore">Restore chat access</option></select>}
        </li>)}</ul>
        {token ? <form className="live-form" onSubmit={(event) => {
          event.preventDefault(); if (message.trim()) void action("/chat", "POST", { text: message }).then(() => setMessage("")).catch(() => {});
        }}><label>Message <input maxLength={400} value={message} onChange={(event) => setMessage(event.target.value)} /></label><button className="primary">Send</button></form>
          : <a href={`/signin?live=${id}`}>Sign in to chat</a>}
      </aside>}
    </>}
  </section>;
}

export function BleepLive({ id, token, embedded = false }: { id?: string; token?: string; embedded?: boolean }) {
  const [status, setStatus] = useState<{ enabled: boolean; can_broadcast: boolean; moderator: boolean }>();
  const [view, setView] = useState("live");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [items, setItems] = useState<Broadcast[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [selected, setSelected] = useState(id);
  const [studio, setStudio] = useState(false);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  useEffect(() => { setSelected(id); }, [id]);
  useEffect(() => {
    let active = true;
    void api.live(token, "/status").then((value) => { if (active) setStatus(value); }).catch(() => {
      if (active) setStatus({ enabled: false, can_broadcast: false, moderator: false });
    });
    return () => { active = false; };
  }, [token]);
  useEffect(() => {
    if (!status?.enabled || selected) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ view, q: query, offset: String(offset) });
      if (category) params.set("category", category);
      const request = view === "reports" ? api.live(token, "/reports").then((result) => { if (active) setReports(result.items); })
        : api.live(token, "/broadcasts?" + params).then((result) => {
          if (active) { setItems(result.items); setNext(result.next); }
        });
      void request.then(() => { if (active) setError(""); }).catch((failure) => { if (active) setError(failure.message); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [status?.enabled, token, view, query, category, selected, offset]);
  const open = (target?: string) => {
    setSelected(target);
    if (!embedded) navigate(target ? "/live/" + target : "/live");
  };
  return <div className="pane bleep-live">
    <header className="live-header"><BleepLogo /><h1>BleepLive</h1>
      {!embedded && <a href="/app">Open Bleep</a>}
      {status?.enabled && status.can_broadcast && token && <button className="primary" onClick={() => setStudio(!studio)}>{studio ? "Close studio" : "Go live"}</button>}
    </header>
    {!status && <p role="status">Loading BleepLive…</p>}
    {status && !status.enabled && <p>BleepLive is unavailable.</p>}
    {status?.enabled && <>
      {studio && token && <Studio token={token} onCreated={open} />}
      {selected ? <><button className="ghost" onClick={() => open()}>Browse broadcasts</button><Watch key={selected} id={selected} token={token} /></> : <>
        <nav className="live-tabs" aria-label="Broadcast views">
          {["live", ...(token ? ["following"] : []), "replays", ...(token && status.can_broadcast ? ["mine"] : []), ...(status.moderator ? ["reports"] : [])].map((item) =>
            <button className="ghost" aria-pressed={view === item} key={item} onClick={() => { setView(item); setOffset(0); }}>
              {({ live: "Live", following: "Following", replays: "Replays", mine: "My broadcasts", reports: "Reports" } as Record<string, string>)[item]}
            </button>)}
        </nav>
        {error && <p role="alert" className="warn">{error}</p>}
        {view === "reports" ? reports.map((report) => <article className="live-panel" key={report.id}>
          <p>{report.reason}</p><button className="ghost" onClick={() => open(report.broadcast_id)}>Review broadcast</button>
          <button className="ghost" onClick={() => void api.live(token, "/reports/" + report.id, "DELETE")
            .then(() => setReports((previous) => previous.filter((item) => item.id !== report.id))).catch((failure) => setError(failure.message))}>Resolve</button>
        </article>) : <>
          <div className="live-filters">
            <label>Search <input type="search" value={query} maxLength={120} onChange={(event) => { setOffset(0); setQuery(event.target.value); }} placeholder="Title or @handle" /></label>
            <label>Category <select value={category} onChange={(event) => { setOffset(0); setCategory(event.target.value); }}>
              <option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}
            </select></label>
          </div>
          {!items.length && <p>No broadcasts to show.</p>}
          <div className="live-grid">{items.map((item) => <button type="button" className="live-tile" key={item.id} onClick={() => open(item.id)}>
            <span className="live-tile-state">{item.state === "live" ? "Live" : item.replay === "published" ? "Replay" : item.replay}</span>
            <strong>{item.title}</strong><span>@{item.channel} · {item.category}</span>
          </button>)}</div>
          {offset > 0 && <button className="ghost" onClick={() => setOffset(Math.max(0, offset - 24))}>Previous</button>}
          {next !== null && <button className="ghost" onClick={() => setOffset(next)}>Next</button>}
        </>}
      </>}
    </>}
  </div>;
}
