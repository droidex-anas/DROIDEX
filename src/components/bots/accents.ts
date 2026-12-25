import type { CSSProperties } from 'react';

/** The colours of your side of the chat. Null is the app's own black or white. */
export const ACCENTS = [
  null,
  'blue',
  'orange',
  'teal',
  'indigo',
  'violet',
  'rose',
  'amber',
] as const;
export type Accent = (typeof ACCENTS)[number];

/** Colours every `.bot-accent-*` inside. */
export function accentStyle(accent: Accent): CSSProperties {
  const [fill, words] =
    accent === null
      ? ['var(--text)', 'var(--bg)']
      : [`var(--bot-accent-${accent})`, `var(--bot-${accent === 'amber' ? 'ink' : 'shine'})`];
  return { '--bot-accent': fill, '--bot-on-accent': words } as CSSProperties;
}
