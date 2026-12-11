export function BleepLogo({ animated = false }: { animated?: boolean }) {
  if (animated) {
    return <img className="bleep-wordmark-animated" src="/bleep-wordmark-animated.svg" alt="Bleep" width={169} height={68} />;
  }
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
    <img src="/bleep-mark.svg" alt="" width={32} height={32} /> Bleep
  </span>;
}
