import type { CSSProperties } from 'react';

const LEAST = 10;

/** What is left of each plan for you. */
export function keptText(share: number): string {
  return share === 100 ? 'Nothing kept back' : `${String(100 - share)}% stays yours`;
}

/** How much of each plan the bot may use before it stops starting work. */
export function ShareSlider({
  share,
  onShare,
  onSettle,
}: {
  share: number;
  /** At every step of a drag. */
  onShare: (share: number) => void;
  /** Once you let go. */
  onSettle?: () => void;
}) {
  return (
    <input
      type="range"
      min={LEAST}
      max={100}
      step={5}
      value={share}
      aria-label="How much of your plans the bot can use"
      aria-valuetext={`${String(share)}%`}
      className="bot-welcome-share"
      style={{ '--share': (share - LEAST) / (100 - LEAST) } as CSSProperties}
      onChange={(event) => {
        onShare(Number(event.target.value));
      }}
      onPointerUp={onSettle}
      onKeyUp={onSettle}
    />
  );
}
