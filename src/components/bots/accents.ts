import type { CSSProperties } from 'react';
import { BOT_HUES, type BotHue } from '@droidex/protocol';

/** The colour of your side of the chat. Null is the app's own black or white. */
export type Accent = 'sky' | BotHue | null;

export const ACCENTS: readonly Accent[] = [null, 'sky', ...BOT_HUES];

/** Colours every `.bot-accent-*` inside. */
export function accentStyle(accent: Accent): CSSProperties {
  const [fill, words] =
    accent === null ? ['var(--text)', 'var(--bg)'] : [`var(--bot-${accent})`, 'var(--bot-ink)'];
  return { '--bot-accent': fill, '--bot-on-accent': words } as CSSProperties;
}
