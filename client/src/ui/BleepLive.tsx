import { useEffect, useRef, useState, type FormEvent } from "react";
import { iceServers } from "../calls/ice";
import { api } from "../net/api";
import { navigate } from "../site/router";
import { BleepLogo } from "./BleepLogo";
import { EmojiPicker, insertEmoji } from "./EmojiPicker";

type Broadcast = {
  id: string; title: string; channel: string; category: string; state: string;
  replay: string; playback: string | null; mine: boolean; can_moderate: boolean; following?: boolean;
  paused?: boolean;
};
type Ingest = { id: string; key: string; rtmps: string; whip: string; whip_token: string };
type Chat = { id: string; handle: string; text: string };
type Report = { id: string; broadcast_id: string; chat_id: string | null; reason: string };
const categories = ["gaming", "music", "sports", "talk", "creative", "other"];
const cameraVideo = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };

function Player({ url, title, live }: { url: string; title: string; live: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const element = video.current!;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    setError(false);
    setWaiting(true);
    if (url.endsWith(".m3u8") && !element.canPlayType("application/vnd.apple.mpegurl")) {
      void import("hls.js").then(({ default: Hls }) => {
        if (disposed) return;
        if (!Hls.isSupported()) { setError(true); return; }
        const hls = new Hls({ liveSyncDurationCount: 2 });
        cleanup = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) setError(true); });
        hls.loadSource(url);
        hls.attachMedia(element);
      }).catch(() => { if (!disposed) setError(true); });
    } else element.src = url;
    return () => { disposed = true; cleanup?.(); element.removeAttribute("src"); element.load(); };
  }, [url, attempt]);
  return <>
    <div className="live-stage">
      <video ref={video} aria-label={title} controls autoPlay={live} muted={live} playsInline
        onCanPlay={() => setWaiting(false)} onPlaying={() => setWaiting(false)}
        onWaiting={() => setWaiting(true)} onError={() => setError(true)} />
      {waiting && !error && <span className="live-stage-status" role="status">Buffering video…</span>}
    </div>
    {error && <div className="live-actions">
      <p role="status">Playback is unavailable.</p>
      <button className="ghost" onClick={() => setAttempt((value) => value + 1)}>Retry playback</button>
    </div>}
  </>;
}

function waitForCameraConnection(peer: RTCPeerConnection, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      peer.removeEventListener("connectionstatechange", check);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new DOMException("Broadcast cancelled.", "AbortError"));
    const check = () => {
      if (peer.connectionState === "connected") finish();
      if (["failed", "closed"].includes(peer.connectionState)) finish(new Error("The camera could not connect to BleepLive."));
    };
    const timer = window.setTimeout(() => finish(new Error("BleepLive did not receive a camera connection. Check that your network can reach the broadcast server, then try again.")), 15000);
    peer.addEventListener("connectionstatechange", check);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else check();
  });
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
  await waitForCameraConnection(peer, signal);
}

function Studio({ token, onCreated, onEnded }: { token: string; onCreated: (id: string) => void; onEnded: () => void }) {
  const [source, setSource] = useState<"browser" | "obs">("browser");
  const [record, setRecord] = useState(false);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("gaming");
  const [input, setInput] = useState<Ingest>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mic, setMic] = useState(true);
  const [paused, setPaused] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraId, setCameraId] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  const preview = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const holding = useRef<{ track: MediaStreamTrack; timer: number } | undefined>(undefined);
  const peer = useRef<RTCPeerConnection | null>(null);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  function stopCamera() {
    pending.current?.abort();
    peer.current?.close();
    peer.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    releaseHolding();
  }
  function releaseHolding() {
    const slate = holding.current;
    if (!slate) return;
    window.clearInterval(slate.timer);
    slate.track.stop();
    holding.current = undefined;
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
      const camera = await navigator.mediaDevices.getUserMedia({ video: cameraVideo, audio: true });
      if (!mounted.current) { camera.getTracks().forEach((track) => track.stop()); return; }
      stream.current = camera;
      setMic(true);
      setReady(true);
      setCameraId(camera.getVideoTracks()[0]?.getSettings().deviceId ?? "");
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      if (mounted.current && stream.current === camera) {
        setCameras(devices.filter((device) => device.kind === "videoinput" && device.deviceId));
      }
    } catch (reason) {
      if (!mounted.current) return;
      const failure = reason as Error;
      setError(failure.name === "NotAllowedError" ? "Allow camera and microphone access in your browser, then try again."
        : failure.name === "NotFoundError" ? "Connect a camera and microphone, then try again." : failure.message);
    }
    finally { setBusy(false); }
  }
  async function switchCamera(id: string) {
    const current = stream.current;
    const previous = current?.getVideoTracks()[0];
    if (!current || !previous || id === cameraId) return;
    const sender = peer.current?.getSenders().find((item) => item.track === previous);
    setBusy(true);
    setError("");
    const replace = async (deviceId: string) => {
      const capture = await navigator.mediaDevices.getUserMedia({
        video: { ...cameraVideo, ...(deviceId && { deviceId: { exact: deviceId } }) }, audio: false,
      });
      const [track] = capture.getVideoTracks();
      try {
        if (!track || stream.current !== current) return;
        track.enabled = !paused;
        await sender?.replaceTrack(track);
        if (stream.current !== current) return;
        current.removeTrack(previous);
        current.addTrack(track);
        previous.stop();
        setCameraId(track.getSettings().deviceId ?? deviceId);
      } finally {
        if (!track || !current.getTracks().includes(track)) capture.getTracks().forEach((item) => item.stop());
      }
    };
    try {
      try {
        await replace(id);
      } catch (failure) {
        if ((failure as Error).name !== "NotReadableError" || stream.current !== current) throw failure;
        // Some phones allow only one camera to be open at a time.
        previous.stop();
        await replace(id);
      }
    } catch {
      if (stream.current !== current) return;
      if (previous.readyState === "ended") {
        try { await replace(cameraId); }
        catch {
          if (stream.current === current) setError("The camera is unavailable. Select a camera to retry.");
          return;
        }
      }
      if (stream.current === current) setError("Could not switch cameras.");
    } finally {
      if (mounted.current) setBusy(false);
    }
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
        const controller = new AbortController();
        pending.current = controller;
        const timeout = window.setTimeout(() => controller.abort(), 25000);
        try {
          await publishCamera(session, stream.current, connection, controller.signal);
        } catch (failure) {
          if (controller.signal.aborted && mounted.current) throw new Error("The media server did not respond in time. Try again.");
          throw failure;
        } finally {
          window.clearTimeout(timeout);
        }
      }
      if (!mounted.current) {
        await api.live(token, "/broadcasts/" + session.id + "/end", "POST");
        return;
      }
      setInput(session);
      onCreated(session.id);
    } catch (reason) {
      peer.current?.close();
      peer.current = null;
      if (session) {
        const failed = session;
        await api.live(token, "/broadcasts/" + failed.id + "/end", "POST").catch(() => {});
      }
      if (mounted.current) setError((reason as Error).message);
    } finally { setBusy(false); }
  }
  async function end() {
    if (!input) return;
    stopCamera();
    setReady(false); setBusy(true);
    try {
      await api.live(token, "/broadcasts/" + input.id + "/end", "POST");
      setInput(undefined); setShowKey(false); setCopyNotice(""); setPaused(false);
      onEnded();
    }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setCopyNotice(label + " copied."); }
    catch { setError("Could not copy " + label.toLowerCase() + "."); }
  }
  async function togglePause() {
    if (!input || !stream.current || busy) return;
    const capture = stream.current;
    const camera = capture.getVideoTracks()[0];
    const sender = peer.current?.getSenders().find((item) => item.track === camera || item.track === holding.current?.track);
    setBusy(true);
    setError("");
    if (!paused) {
      capture.getTracks().forEach((track) => { track.enabled = false; });
      setPaused(true);
    }
    try {
      if (!paused && camera && sender && typeof HTMLCanvasElement.prototype.captureStream === "function") {
        const canvas = document.createElement("canvas");
        canvas.width = camera.getSettings().width ?? 1280;
        canvas.height = camera.getSettings().height ?? 720;
        const context = canvas.getContext("2d");
        if (context) {
          const draw = () => {
            context.fillStyle = "#050912";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.fillStyle = "#fff";
            context.font = `${canvas.height / 13}px sans-serif`;
            context.textAlign = "center";
            context.textBaseline = "middle";
            context.fillText("Broadcast paused", canvas.width / 2, canvas.height / 2);
          };
          draw();
          const [track] = canvas.captureStream(10).getVideoTracks();
          if (track) {
            holding.current = { track, timer: window.setInterval(draw, 100) };
            // The original camera is disabled even if the encoder rejects the slate track.
            await sender.replaceTrack(track).catch(() => releaseHolding());
          }
        }
      }
      await api.live(token, "/broadcasts/" + input.id + "/pause", "PUT", { paused: !paused });
      if (paused && stream.current === capture) {
        if (holding.current && camera && sender) {
          await sender.replaceTrack(camera);
          releaseHolding();
        }
        capture.getTracks().forEach((track) => { track.enabled = track.kind === "video" || mic; });
        setPaused(false);
      }
    } catch {
      setError("Could not update the room. Camera and microphone remain paused.");
    } finally { setBusy(false); }
  }
  return <section className="live-panel live-studio">
    <h2>Creator studio</h2>
    {error && <p role="alert" className="warn">{error}</p>}
    {input ? <>
      <p role="status">{source === "obs" ? "Paste these settings into OBS, then select Start Streaming there." : "Camera connected. Your watch page will show video as soon as playback is ready."}</p>
      {source === "obs" && <>
        <label>OBS server <input readOnly value={input.rtmps} /></label>
        <label>Stream key <input readOnly type={showKey ? "text" : "password"} value={input.key} /></label>
        <div className="live-actions">
          <button className="ghost" onClick={() => void copy(input.rtmps, "Server address")}>Copy server</button>
          <button className="ghost" onClick={() => void copy(input.key, "Stream key")}>Copy key</button>
          <button className="ghost" aria-pressed={showKey} onClick={() => setShowKey(!showKey)}>{showKey ? "Hide key" : "Show key"}</button>
          <button className="ghost" onClick={() => void api.live(token, "/broadcasts/" + input.id + "/rotate", "POST").then((replacement) => {
            setInput(replacement); setCopyNotice("Stream key rotated.");
          }).catch((reason) => setError(reason.message))}>Rotate key</button>
        </div>
        {copyNotice && <p role="status">{copyNotice}</p>}
      </>}
      <div className="live-actions">
        {source === "browser" && <button className="ghost" disabled={busy} onClick={() => void togglePause()}>{paused ? "Resume broadcast" : "Pause broadcast"}</button>}
        <button className="primary" disabled={busy} onClick={() => void end()}>End stream</button>
      </div>
    </> : <form className="live-form" onSubmit={(event) => void start(event)}>
      <label>Title <input required minLength={3} maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label>Category <select value={category} onChange={(event) => setCategory(event.target.value)}>
        {categories.map((item) => <option key={item}>{item}</option>)}
      </select></label>
      <label>Source <select disabled={busy} value={source} onChange={(event) => {
        stopCamera(); setReady(false); setSource(event.target.value === "obs" ? "obs" : "browser");
      }}><option value="browser">Browser camera</option><option value="obs">OBS</option></select></label>
      <label className="live-check"><input type="checkbox" checked={record} onChange={(event) => setRecord(event.target.checked)} /> Record a private replay</label>
      <p className="note">Your live video and chat are public.</p>
      {source === "browser" && !ready && <button type="button" className="ghost" disabled={busy} onClick={() => void previewCamera()}>Preview camera and microphone</button>}
      <button className="primary" disabled={busy || title.trim().length < 3 || (source === "browser" && !ready)}>{source === "obs" ? "Get OBS settings" : busy && ready ? "Connecting camera…" : "Go live"}</button>
    </form>}
    {ready && <>
    <div className="live-stage live-preview">
      <video ref={preview} autoPlay muted playsInline aria-label="Camera preview" />
      {paused && <div className="live-paused" role="status">Broadcast paused</div>}
      <button disabled={paused} className="ghost live-stage-status" aria-pressed={!mic} onClick={() => {
        stream.current?.getAudioTracks().forEach((track) => { track.enabled = !mic; });
        setMic(!mic);
      }}>{mic ? "Mute microphone" : "Unmute microphone"}</button>
    </div>
    {cameras.length > 1 && <label className="live-camera-picker">Camera view
      <select disabled={busy || paused} value={cameraId} onChange={(event) => void switchCamera(event.target.value)}>
        {!cameras.some((camera) => camera.deviceId === cameraId) && <option value={cameraId}>Current camera</option>}
        {cameras.map((camera, index) => <option key={camera.deviceId} value={camera.deviceId}>{camera.label || "Camera " + (index + 1)}</option>)}
      </select>
    </label>}
    </>}
  </section>;
}

function Watch({ id, token, studioOwnsStream, immersive }: { id: string; token?: string; studioOwnsStream: boolean; immersive: boolean }) {
  const [item, setItem] = useState<Broadcast>();
  const [chat, setChat] = useState<Chat[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const chatList = useRef<HTMLUListElement>(null);
  const composer = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLElement>(null);
  const [showChat, setShowChat] = useState(true);
  const followChat = useRef(true);
  const endpoint = "/broadcasts/" + id;
  const refresh = () => api.live(token, endpoint).then(setItem);
  useEffect(() => {
    let active = true;
    const update = () => void api.live(token, endpoint).then((value) => {
      if (active) { setItem(value); setRefreshError(""); }
    }).catch((failure) => {
      if (active) setRefreshError(failure.message);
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
  useEffect(() => {
    if (followChat.current && chatList.current) chatList.current.scrollTop = chatList.current.scrollHeight;
  }, [chat]);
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
  return <section ref={stage} className={"live-watch" + (immersive && item?.state === "live" && !studioOwnsStream ? " live-immersive" : "")}>
    {(error || refreshError) && <p role="alert" className="warn">{error || refreshError}</p>}
    {notice && <p role="status">{notice}</p>}
    {!item && !refreshError && <p role="status">Loading broadcast…</p>}
    {item && <>
      <section className={"live-panel live-watch-video" + (studioOwnsStream ? " live-studio-monitor" : "")}>
        {item.paused && !studioOwnsStream && <div className="live-paused" role="status">Broadcast paused</div>}
        {studioOwnsStream ? null : item.playback ? <Player url={item.playback} title={item.title} live={item.state === "live"} /> :
          <div className="live-stage live-placeholder" role="status">
            {item.state === "starting" ? "Waiting for the first video frames…" : item.replay === "processing" ? "Processing replay…" : "Broadcast ended"}
          </div>}
        <h2>{item.title}</h2>
        <p className="note">@{item.channel} · {item.category}</p>
        {item.state === "live" && <>
          <button className="ghost" onClick={() => setShowChat(!showChat)}>{showChat ? "Hide chat" : "Show chat"}</button>
          {!studioOwnsStream && <button className="ghost" onClick={() => {
            if (document.fullscreenElement === stage.current) void document.exitFullscreen().catch(() => {});
            else void stage.current?.requestFullscreen?.().catch(() => {});
          }}>Toggle browser full screen</button>}
        </>}
        {token && !item.mine && <button className="ghost" onClick={() => doAction("/follow", item.following ? "DELETE" : "PUT")}>{item.following ? "Unfollow" : "Follow"}</button>}
        {token && <button className="ghost" onClick={() => report()}>Report broadcast</button>}
        {item.can_moderate && !studioOwnsStream && item.state !== "ended" && <button className="ghost" onClick={() => doAction("/end", "POST")}>End broadcast</button>}
        {item.mine && item.replay === "ready" && <button className="primary" onClick={() => doAction("/replay", "PUT")}>Publish replay</button>}
        {item.can_moderate && item.replay === "published" && <button className="ghost" onClick={() => doAction("/replay?unpublish=true", "PUT")}>Unpublish replay</button>}
        {item.can_moderate && ["ready", "published"].includes(item.replay) &&
          <button className="ghost" onClick={() => { if (window.confirm("Delete this replay?")) doAction("/replay", "DELETE"); }}>Delete replay</button>}
        <button className="ghost" onClick={() => {
          void navigator.clipboard.writeText(location.origin + "/live/" + id).then(() => setNotice("Link copied.")).catch(() => setError("Could not copy the link."));
        }}>Copy watch link</button>
      </section>
      {item.state === "live" && showChat && <aside className="live-panel live-chat-overlay">
        <h2>Live chat</h2>
        {!chat.length && <p className="note">No messages yet.</p>}
        <ul ref={chatList} className="live-chat" aria-label="Live messages" onScroll={(event) => {
          const list = event.currentTarget;
          followChat.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
        }}>{chat.map((entry) => <li key={entry.id}>
          <strong>@{entry.handle}</strong> {entry.text}
          {token && <button className="ghost" onClick={() => report(entry.id)}>Report</button>}
          {item.can_moderate && <select aria-label={"Moderate @" + entry.handle} value="" onChange={(event) => {
            if (event.target.value) doAction("/chat/" + entry.id + "/moderate", "POST", { action: event.target.value });
          }}><option value="">Moderate</option><option value="remove">Remove message</option><option value="mute">Mute for 10 minutes</option><option value="ban">Ban from chat</option><option value="restore">Restore chat access</option></select>}
        </li>)}</ul>
        {token ? <form className="live-form" onSubmit={(event) => {
          event.preventDefault(); if (message.trim()) void action("/chat", "POST", { text: message }).then(() => setMessage("")).catch(() => {});
        }}><label>Message <input ref={composer} maxLength={400} value={message} onChange={(event) => setMessage(event.target.value)} /></label>
          <div className="live-actions"><EmojiPicker onPick={(emoji) => insertEmoji(composer.current, message, setMessage, emoji, 400)} /><button className="primary">Send</button></div></form>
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
  const [studioStream, setStudioStream] = useState<string>();
  const [immersive, setImmersive] = useState(true);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [offset, setOffset] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  useEffect(() => { setSelected(id); setImmersive(true); }, [id]);
  useEffect(() => {
    function exit(event: KeyboardEvent) { if (event.key === "Escape") setImmersive(false); }
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, []);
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
    setLoading(true);
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ view, q: query, offset: String(offset) });
      if (category) params.set("category", category);
      const request = view === "reports" ? api.live(token, "/reports").then((result) => { if (active) setReports(result.items); })
        : api.live(token, "/broadcasts?" + params).then((result) => {
          if (active) { setItems(result.items); setNext(result.next); }
        });
      void request.then(() => { if (active) setError(""); }).catch((failure) => {
        if (active) setError(failure.message);
      }).finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [status?.enabled, token, view, query, category, selected, offset, revision]);
  const open = (target?: string) => {
    setSelected(target);
    setImmersive(true);
    if (!embedded) navigate(target ? "/live/" + target : "/live");
  };
  return <div className={"pane bleep-live" + (selected && immersive ? " live-room-open" : "") + (studioStream === selected && studioStream && immersive ? " live-creator-room" : "")}>
    <header className="live-header"><BleepLogo /><h1>BleepLive</h1>
      {!embedded && <a href="/app">Open Bleep</a>}
      {status?.enabled && status.can_broadcast && token && !studioStream && <button className="primary" onClick={() => setStudio(!studio)}>{studio ? "Close studio" : "Go live"}</button>}
    </header>
    {!status && <p role="status">Loading BleepLive…</p>}
    {status && !status.enabled && <p>BleepLive is unavailable.</p>}
    {status?.enabled && <>
      {studio && token && <Studio token={token} onCreated={(target) => { setStudioStream(target); open(target); }}
        onEnded={() => { setStudioStream(undefined); setRevision((value) => value + 1); }} />}
      {selected ? <><div className="live-room-navigation">
        <button className="ghost" onClick={() => open()}>Browse broadcasts</button>
        <button className="ghost" onClick={() => setImmersive(!immersive)}>{immersive ? "Exit full screen" : "Full screen"}</button>
      </div><Watch key={selected} id={selected} token={token} immersive={immersive} studioOwnsStream={studioStream === selected} /></> : <>
        <nav className="live-tabs" aria-label="Broadcast views">
          {["live", ...(token ? ["following"] : []), "replays", ...(token && status.can_broadcast ? ["mine"] : []), ...(status.moderator ? ["reports"] : [])].map((item) =>
            <button className="ghost" aria-pressed={view === item} key={item} onClick={() => { setView(item); setOffset(0); }}>
              {({ live: "Live", following: "Following", replays: "Replays", mine: "My broadcasts", reports: "Reports" } as Record<string, string>)[item]}
            </button>)}
        </nav>
        <div className="live-actions">
          <button className="ghost" disabled={loading} onClick={() => setRevision((value) => value + 1)}>Refresh</button>
          {loading && <p className="note" role="status">Loading broadcasts…</p>}
        </div>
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
          {!loading && !error && !items.length && <div className="live-panel live-empty">
            <h2>{query || category ? "No matching broadcasts" : view === "live" ? "Nobody is live right now" : view === "following" ? "Nobody you follow is live" : view === "replays" ? "No published replays" : "No broadcasts yet"}</h2>
            {view === "live" && !query && !category && <button className="ghost" onClick={() => { setView("replays"); setOffset(0); }}>Browse replays</button>}
          </div>}
          <div className="live-grid" aria-busy={loading}>{items.map((item) => <button type="button" className="live-tile" key={item.id} onClick={() => open(item.id)}>
            <span className="live-tile-state" data-live={item.state === "live"}>{item.state === "live" ? "Live" : item.state === "starting" ? "Starting" : item.replay === "published" ? "Replay" : item.replay === "ready" ? "Private replay" : item.replay === "processing" ? "Processing replay" : "Ended"}</span>
            <strong>{item.title}</strong><span>@{item.channel} · {item.category}</span>
          </button>)}</div>
          {offset > 0 && <button className="ghost" onClick={() => setOffset(Math.max(0, offset - 24))}>Previous</button>}
          {next !== null && <button className="ghost" onClick={() => setOffset(next)}>Next</button>}
        </>}
      </>}
    </>}
  </div>;
}
