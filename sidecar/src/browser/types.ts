import type {
  BrowserBox,
  BrowserSignIn,
  BrowserViewport,
  BrowserViewportMode,
  PageReference,
  SimulatorReference,
} from '@droidex/protocol';

export interface BrowserScreenshotOptions {
  /** Crop to this element from browser_read_page. */
  ref?: string;
  /** Crop to this viewport region, in CSS pixels. */
  region?: BrowserBox;
  fullPage?: boolean;
  format?: 'jpeg' | 'png';
}

export interface BrowserScreenshot {
  /** Base64 image bytes. */
  image: string;
  mimeType: 'image/jpeg' | 'image/png';
  /** The geometry line and the [Title · url] footer. */
  text: string;
}

export interface BrowserSnapshot {
  url: string;
  title?: string;
  scroll: { x: number; y: number };
  canGoBack?: boolean;
  canGoForward?: boolean;
}

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** What an action points at: a ref from browser_read_page, or a viewport point. */
export type BrowserTarget = { ref: string } | { x: number; y: number };

type BrowserModifier = 'Alt' | 'Control' | 'Meta' | 'Shift';

/** Whether to say OK to what the page asks, such as "Delete it?" or "Leave?". */
export interface BrowserConfirm {
  confirm?: boolean;
}

export interface BrowserFillOptions extends BrowserConfirm {
  /** The chat's project folder, which a file for the page has to come from. */
  folder?: string;
}

export interface BrowserTypeOptions extends BrowserConfirm {
  ref?: string;
  submit?: boolean;
}

export interface BrowserPressOptions extends BrowserConfirm {
  repeat?: number;
}

export interface BrowserClickOptions extends BrowserConfirm {
  button?: 'left' | 'right' | 'middle';
  count?: number;
  modifiers?: BrowserModifier[];
}

/** What browser_wait waits for: all of the given conditions, or just the time. */
export interface BrowserWaitCondition {
  text?: string;
  textGone?: string;
  ref?: string;
  urlIncludes?: string;
  waitMs?: number;
}

/** An action's page afterwards, and what the agent reads about it. */
export interface BrowserActionResult {
  snapshot: BrowserSnapshot;
  /** What changed besides the action, then the [Title · url] footer. */
  text: string;
  /** For a scroll in a direction, whether anything moved. */
  scrolled?: boolean | undefined;
  /** For a login to fill, the site the user has to be asked about first. */
  signIn?: BrowserSignIn | undefined;
}

/** The part of a long text to read. */
export interface BrowserTextRange {
  maxChars?: number;
  offset?: number;
}

export interface BrowserReadOptions extends BrowserTextRange {
  ref?: string;
  filter?: 'interactive' | 'all';
}

export interface BrowserState extends BrowserSnapshot {
  browserSessionId: string;
  appSessionId?: string;
  viewport: BrowserViewport;
  viewportMode: BrowserViewportMode;
  userControl?: boolean;
  error?: string;
}

export type StoredPageReference = PageReference & { createdAt: string };
export type StoredSimulatorReference = SimulatorReference & { createdAt: string };
export type StoredDesignReference = StoredPageReference | StoredSimulatorReference;

export interface DesignPromptPack {
  appSessionId: string;
  createdAt: string;
  instruction: string;
  references: StoredDesignReference[];
}
