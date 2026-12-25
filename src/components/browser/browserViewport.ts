import type { BrowserViewport, BrowserViewportMode } from '@droidex/protocol';
import type { Size } from './browserGeometry';

const FIT_FALLBACK_VIEWPORT: BrowserViewport = {
  width: 1200,
  height: 800,
  deviceScaleFactor: 2,
};

// The standard sizes; the sidecar has the same ones for agents.
const PRESET_VIEWPORTS: Record<Exclude<BrowserViewportMode, 'fit'>, BrowserViewport> = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2 },
  laptop: { width: 1280, height: 800, deviceScaleFactor: 2 },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 2 },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2 },
};

export const VIEWPORT_LABELS: Record<BrowserViewportMode, string> = {
  fit: 'Fit',
  desktop: 'Desktop',
  laptop: 'Laptop',
  tablet: 'Tablet',
  mobile: 'Phone',
};

export function viewportFromFrame(size: Size): BrowserViewport {
  if (size.width <= 1 || size.height <= 1) return FIT_FALLBACK_VIEWPORT;
  return {
    width: pixels(size.width),
    height: pixels(size.height),
    deviceScaleFactor: 2,
  };
}

export function viewportForMode(
  mode: BrowserViewportMode,
  fitViewport: BrowserViewport,
): BrowserViewport {
  return mode === 'fit' ? fitViewport : PRESET_VIEWPORTS[mode];
}

const PAGE_PADDING = 18;

/**
 * Where the page sits in the pane. Fit fills it edge to edge; a standard size keeps its own CSS size, scaled down to fit and
 * centred, so the page lays out exactly as the agent sees it.
 */
export function pageLayout(
  frame: Size,
  viewport: BrowserViewport,
  mode: BrowserViewportMode,
  padding = PAGE_PADDING,
): Size & { left: number; top: number; scale?: number } {
  if (mode === 'fit') {
    return { width: pixels(frame.width), height: pixels(frame.height), left: 0, top: 0 };
  }
  const availableWidth = Math.max(1, frame.width - padding * 2);
  const availableHeight = Math.max(1, frame.height - padding * 2);
  const scale = Math.min(1, availableWidth / viewport.width, availableHeight / viewport.height);
  const width = viewport.width * scale;
  const height = viewport.height * scale;
  return {
    width: Math.round(width),
    height: Math.round(height),
    left: Math.round((frame.width - width) / 2),
    top: Math.round((frame.height - height) / 2),
    scale,
  };
}

export function sameViewport(a: BrowserViewport, b: BrowserViewport): boolean {
  return (
    a.width === b.width && a.height === b.height && a.deviceScaleFactor === b.deviceScaleFactor
  );
}

/** Where text typed in the address bar that is not an address is searched. */
export const SEARCH_URL = 'https://www.google.com/search?q=';

export function normalizeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'about:blank';
  if (/^(https?:|file:|about:)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  const ipv6Loopback = normalizeBareIpv6Loopback(trimmed);
  if (ipv6Loopback) return ipv6Loopback;
  if (/^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?(\/|$)/i.test(trimmed))
    return `http://${trimmed}`;
  // As in a browser's address bar, the part before the first /, ? or # decides,
  // read by the URL parser itself. With a space in it, it is a search, as in
  // Chromium. A login makes the input a site, so it is never sent to a search;
  // so does a host with a dot (a number-only one only as a whole IPv4), an IP
  // or a typed port. Anything else, an @handle included, is a search.
  const authority = trimmed.split(/[/?#]/, 1)[0];
  if (!/\s/.test(authority) && URL.canParse(`https://${authority}`)) {
    const { hostname, username, password } = new URL(`https://${authority}`);
    const local = hostname === 'localhost' || hostname === '127.0.0.1';
    // The host as typed: the parser reads 1.2 as the IPv4 1.0.0.2.
    const typedHost = authority.replace(/:\d+$/, '');
    const numberOnly = /^[\d.]+$/.test(typedHost);
    const site =
      local ||
      Boolean(username || password) ||
      (!authority.includes('@') &&
        ((hostname.includes('.') && (!numberOnly || /^\d+(\.\d+){3}$/.test(typedHost))) ||
          hostname.startsWith('[') ||
          /:\d+$/.test(authority)));
    if (site) return `${local ? 'http' : 'https'}://${trimmed}`;
  }
  return `${SEARCH_URL}${encodeURIComponent(trimmed)}`;
}

function normalizeBareIpv6Loopback(value: string): string | null {
  const match = /^::1(?::(\d+))?(\/.*)?$/i.exec(value);
  if (!match) return null;
  const port = match[1] ? `:${match[1]}` : '';
  const path = match.at(2) ?? '';
  return `http://[::1]${port}${path}`;
}

function pixels(value: number): number {
  return Math.max(1, Math.round(value));
}
