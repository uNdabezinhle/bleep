import { useEffect, useState } from "react";
import { gridWinner, matchDeck } from "../games/puzzles";

export function BleepGames() {
  const [mode, setMode] = useState<"grid" | "match">("grid");
  const [board, setBoard] = useState<number[]>(() => Array(16).fill(0));
  const [deck, setDeck] = useState(matchDeck);
  const [shown, setShown] = useState<number[]>([]);
  const [matched, setMatched] = useState<number[]>([]);
  const [tries, setTries] = useState(0);
  const winner = gridWinner(board);
  const turn = board.filter(Boolean).length % 2 + 1;
  const drawn = board.every(Boolean) && !winner;
  useEffect(() => {
    if (shown.length !== 2) return;
    const timer = window.setTimeout(() => {
      if (deck[shown[0]] === deck[shown[1]]) setMatched((old) => [...old, ...shown]);
      setShown([]);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [shown, deck]);
  return <div className="pane updates-pane">
    <h1 className="pane-title">BleepGames</h1>
    <p className="note">Play on this device. No money or prizes are involved.</p>
    <div className="calendar-tools" role="group" aria-label="Choose a game">
      <button className="ghost top-action" aria-pressed={mode === "grid"} onClick={() => setMode("grid")}>Bleep Grid</button>
      <button className="ghost top-action" aria-pressed={mode === "match"} onClick={() => setMode("match")}>Bleep Match</button>
    </div>
    {mode === "grid" ? <section className="update-section">
      <h2>Bleep Grid</h2><p>Take turns placing marks. Three in a row wins.</p>
      <p role="status">{winner ? `Player ${winner} wins.` : drawn ? "Draw." : `Player ${turn}’s turn.`}</p>
      <div className="bleep-game-grid">
        {board.map((value, index) => <button className="ghost top-action" key={index}
          disabled={!!value || !!winner || drawn}
          aria-label={`Row ${Math.floor(index / 4) + 1}, column ${index % 4 + 1}, ${value ? "player " + value : "empty"}`}
          onClick={() => setBoard((previous) => previous.map((cell, i) => i === index ? turn : cell))}>
          {value === 1 ? "×" : value === 2 ? "○" : "·"}
        </button>)}
      </div>
      <button className="ghost top-action" onClick={() => setBoard(Array(16).fill(0))}>New round</button>
    </section> : <section className="update-section">
      <h2>Bleep Match</h2><p>Flip two cards at a time and find all six pairs.</p>
      <p role="status">{matched.length === deck.length ? `All pairs found in ${tries} tries.` : `${matched.length / 2} of 6 pairs · ${tries} tries`}</p>
      <div className="bleep-game-grid">
        {deck.map((value, index) => {
          const visible = matched.includes(index) || shown.includes(index);
          return <button className="ghost top-action" key={index} aria-label={`Card ${index + 1}, ${visible ? value : "face down"}`}
            disabled={visible || shown.length === 2} onClick={() => { if (shown.length === 1) setTries(tries + 1); setShown([...shown, index]); }}>
            {visible ? value : "?"}
          </button>;
        })}
      </div>
      <button className="ghost top-action" onClick={() => { setDeck(matchDeck()); setShown([]); setMatched([]); setTries(0); }}>Shuffle</button>
    </section>}
  </div>;
}
