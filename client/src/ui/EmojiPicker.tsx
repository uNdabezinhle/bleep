import { useRef, useState, type ReactNode } from "react";

const emojis = ["😀", "😂", "❤️", "👍", "👏", "🔥", "🎉", "🙌", "😍", "😮", "😢", "🙏", "💜", "👋", "✨", "💯"];

export function EmojiPicker({ onPick, label = "Insert emoji" }: { onPick: (emoji: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  return <span className="emoji-picker" onKeyDown={(event) => {
    if (event.key === "Escape" && open) { event.stopPropagation(); setOpen(false); }
  }}>
    <button type="button" className="ghost" aria-label={label} aria-expanded={open}
      onMouseDown={(event) => event.preventDefault()} onClick={() => setOpen(!open)}>😊</button>
    {open && <span className="emoji-options" role="group" aria-label={label}>
      {emojis.map((emoji) => <button type="button" key={emoji}
        onMouseDown={(event) => event.preventDefault()} onClick={() => { onPick(emoji); setOpen(false); }}>{emoji}</button>)}
    </span>}
  </span>;
}

export function insertEmoji(element: HTMLInputElement | HTMLTextAreaElement | null, value: string,
  setValue: (value: string) => void, emoji: string, limit = Infinity) {
  const start = element?.selectionStart ?? value.length;
  const end = element?.selectionEnd ?? start;
  const next = value.slice(0, start) + emoji + value.slice(end);
  if (next.length > limit) return;
  setValue(next);
  requestAnimationFrame(() => {
    element?.focus();
    element?.setSelectionRange(start + emoji.length, start + emoji.length);
  });
}

export function EmojiComposer({ children, value, onChange, limit }: {
  children: ReactNode; value: string; onChange: (value: string) => void; limit?: number;
}) {
  const container = useRef<HTMLDivElement>(null);
  return <div className="emoji-composer" ref={container}>
    {children}
    <EmojiPicker onPick={(emoji) => insertEmoji(container.current?.querySelector("textarea, input") ?? null,
      value, onChange, emoji, limit)} />
  </div>;
}
