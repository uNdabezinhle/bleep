import { useEffect, useState } from "react";
import { api } from "../net/api";
import type { Runtime } from "../runtime";

const pretty = (number: string) => number.match(/.{1,4}/g)?.join(" ") ?? "";

export function Dialler({ runtime, token, onSchedule }: { runtime: Runtime; token: string; onSchedule: () => void }) {
  const [digits, setDigits] = useState("");
  const [match, setMatch] = useState<Awaited<ReturnType<Runtime["resolveBleepNumber"]>> | null>(null);
  const [own, setOwn] = useState<{ number: string | null; enabled: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    void api.bleepNumber(token).then((value) => { if (active) setOwn(value); })
      .catch(() => { if (active) setMessage("Could not load number sharing."); });
    return () => { active = false; };
  }, [token]);
  const edit = (value: string) => {
    const compact = value.replace(/[ -]/g, "");
    if (!/^[0-9]{0,12}$/.test(compact)) return;
    setDigits(compact);
    setMatch(null);
    setMessage("");
  };
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await work(); }
    catch (e) { setMessage((e as Error).message.includes("404") ? "Bleep number unavailable." : (e as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="pane">
    <header className="pane-heading"><h1 className="pane-title">Calls</h1><button className="ghost top-action" onClick={onSchedule}>Schedule</button></header>
    <section className="card" style={{ padding: 16, maxWidth: 420 }}>
      <h2>Dialler</h2>
      <p>Enter a Bleep number to call another Bleep user.</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (busy || digits.length !== 12) return;
        void act(async () => {
          const peer = await runtime.resolveBleepNumber(digits);
          if (match) {
            if (match.mailboxId !== peer.mailboxId) throw new Error("Bleep number unavailable.");
            await runtime.startCall(peer, "audio", digits);
            setMatch(null);
          } else setMatch(peer);
        });
      }}>
        <label>Bleep number <input type="tel" inputMode="numeric" value={pretty(digits)} disabled={busy} onChange={(e) => edit(e.target.value)} /></label>
        <div className="dialler-pad" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, margin: "12px 0" }}>
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) =>
            <button type="button" className="ghost" disabled={busy || digits.length === 12} key={digit} onClick={() => edit(digits + digit)}>{digit}</button>
          )}
          <button type="button" className="ghost" disabled={busy} onClick={() => void act(async () => {
            const pasted = (await navigator.clipboard.readText()).trim();
            if (!/^[0-9]{12}$/.test(pasted.replace(/[ -]/g, ""))) throw new Error("Clipboard does not contain a Bleep number.");
            edit(pasted);
          })}>Paste</button>
          <button type="button" className="ghost" disabled={busy || digits.length === 12} onClick={() => edit(digits + "0")}>0</button>
          <button type="button" className="ghost" disabled={busy || !digits} onClick={() => edit(digits.slice(0, -1))}>Backspace</button>
        </div>
        {match && <p>Call <strong>{match.displayName}</strong>?</p>}
        <button className="primary" disabled={busy || digits.length !== 12}>{match ? "Start voice call" : "Find Bleep user"}</button>
      </form>
      <h2>Your Bleep number</h2>
      <p>Enable sharing to let signed-in Bleep users who have your number find and call you.</p>
      {own?.number && <p>{pretty(own.number)} {own.enabled && <button type="button" className="ghost" disabled={busy} onClick={() => void act(async () => {
        await navigator.clipboard.writeText(pretty(own.number!));
        setMessage("Bleep number copied.");
      })}>Copy</button>}</p>}
      <button type="button" className="ghost" disabled={!own || busy} onClick={() => {
        if (own) void act(async () => setOwn(await api.setBleepNumber(token, !own.enabled)));
      }}>{own?.enabled ? "Turn off number sharing" : "Enable number sharing"}</button>
      {message && <p role="status">{message}</p>}
    </section>
  </div>;
}
