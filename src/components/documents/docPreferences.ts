import { useSyncExternalStore } from 'react';

export type DocFontStyle = 'sans' | 'serif' | 'mono';
export type DocPageWidth = 'compact' | 'standard' | 'wide';

const DOC_SCALES = [0.85, 0.92, 1, 1.12, 1.25] as const;
export type DocScale = (typeof DOC_SCALES)[number];

interface DocViewPreferences {
  fontStyle: DocFontStyle;
  scale: DocScale;
  width: DocPageWidth;
}

export interface MarkdownHeadingItem {
  line: number;
  level: 1 | 2 | 3;
  text: string;
  slug: string;
}

const STORAGE_KEY = 'droidex:doc-view-prefs';

const DEFAULT_PREFS: DocViewPreferences = {
  fontStyle: 'sans',
  scale: 1,
  width: 'standard',
};

export const DOC_FONT_CLASS: Record<DocFontStyle, string> = {
  sans: 'font-sans',
  serif: 'font-serif',
  mono: 'font-mono',
};

export const DOC_FONT_LABEL: Record<DocFontStyle, string> = {
  sans: 'Sans',
  serif: 'Serif',
  mono: 'Mono',
};

export const DOC_WIDTH_CLASS: Record<DocPageWidth, string> = {
  compact: 'max-w-xl',
  standard: 'max-w-2xl',
  wide: 'max-w-4xl',
};

export const DOC_WIDTH_LABEL: Record<DocPageWidth, string> = {
  compact: 'Compact',
  standard: 'Standard',
  wide: 'Wide',
};

const listeners = new Set<() => void>();

function readStoredPrefs(): DocViewPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<DocViewPreferences>;
    const fontStyle: DocFontStyle =
      parsed.fontStyle === 'serif' || parsed.fontStyle === 'mono' ? parsed.fontStyle : 'sans';
    const width: DocPageWidth =
      parsed.width === 'compact' || parsed.width === 'wide' ? parsed.width : 'standard';
    const scale: DocScale = DOC_SCALES.find((item) => item === parsed.scale) ?? 1;
    return { fontStyle, scale, width };
  } catch {
    return DEFAULT_PREFS;
  }
}

let currentPrefs: DocViewPreferences | null = null;

function getPrefs(): DocViewPreferences {
  currentPrefs ??= typeof window !== 'undefined' ? readStoredPrefs() : DEFAULT_PREFS;
  return currentPrefs;
}

function updatePrefs(patch: Partial<DocViewPreferences>): void {
  currentPrefs = { ...getPrefs(), ...patch };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(currentPrefs));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
  for (const listener of listeners) listener();
}

function subscribePrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDocPreferences() {
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs, () => DEFAULT_PREFS);

  const scaleIndex = DOC_SCALES.indexOf(prefs.scale);
  const canZoomOut = scaleIndex > 0;
  const canZoomIn = scaleIndex >= 0 && scaleIndex < DOC_SCALES.length - 1;

  const zoomOut = () => {
    if (scaleIndex > 0) updatePrefs({ scale: DOC_SCALES[scaleIndex - 1] });
  };

  const zoomIn = () => {
    if (scaleIndex >= 0 && scaleIndex < DOC_SCALES.length - 1) {
      updatePrefs({ scale: DOC_SCALES[scaleIndex + 1] });
    }
  };

  const resetZoom = () => {
    updatePrefs({ scale: 1 });
  };

  const cycleWidth = () => {
    const order: DocPageWidth[] = ['compact', 'standard', 'wide'];
    const next = order[(order.indexOf(prefs.width) + 1) % order.length];
    updatePrefs({ width: next });
  };

  const cycleFontStyle = () => {
    const order: DocFontStyle[] = ['sans', 'serif', 'mono'];
    const next = order[(order.indexOf(prefs.fontStyle) + 1) % order.length];
    updatePrefs({ fontStyle: next });
  };

  return {
    prefs,
    canZoomOut,
    canZoomIn,
    zoomOut,
    zoomIn,
    resetZoom,
    cycleWidth,
    cycleFontStyle,
    setFontStyle: (fontStyle: DocFontStyle) => {
      updatePrefs({ fontStyle });
    },
  };
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function extractMarkdownHeadings(markdown: string): MarkdownHeadingItem[] {
  const result: MarkdownHeadingItem[] = [];
  const lines = markdown.split('\n');
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,3})\s+(.+?)\s*#*$/.exec(line);
    if (!match) continue;
    const text = match[2];
    result.push({
      line: i + 1,
      level: match[1].length as 1 | 2 | 3,
      text,
      slug: slugifyHeading(text),
    });
  }
  return result;
}
