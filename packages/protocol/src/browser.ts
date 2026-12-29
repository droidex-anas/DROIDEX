import type { AgentCursorLook } from './computerUse.js';
import type { SimulatorReference } from './simulator.js';

export interface BrowserViewport {
  width: number;
  height: number;
  deviceScaleFactor: number;
}

export type BrowserViewportMode = 'fit' | 'desktop' | 'laptop' | 'tablet' | 'mobile';

/** The scheme a page is asked for; auto follows the system's setting. */
export type BrowserColorScheme = 'light' | 'dark' | 'auto';

export type BrowserScrollDirection = 'up' | 'down' | 'left' | 'right';

export interface BrowserBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserState {
  browserSessionId: string;
  appSessionId?: string;
  /** The page of a chat of Bot, which no session list names. */
  bot?: true;
  /** The user has the page to themselves: its agent can neither use nor see it until they give it back. */
  userControl?: boolean;
  url: string;
  title?: string;
  viewport: BrowserViewport;
  viewportMode: BrowserViewportMode;
  scroll: { x: number; y: number };
  canGoBack?: boolean;
  canGoForward?: boolean;
  error?: string;
}

export interface BrowserNativeSnapshot {
  url: string;
  title?: string;
  scroll: { x: number; y: number };
  canGoBack?: boolean;
  canGoForward?: boolean;
}

export interface BrowserElementInspection {
  selector: string;
  tagName: string;
  role?: string;
  name?: string;
  text?: string;
  attributes: Record<string, string>;
  /** Computed styles that say how it looks: colours, font, display, spacing. */
  styles: Record<string, string>;
  box: BrowserBox;
  html: string;
  iframe?: {
    src?: string;
    accessible: boolean;
  };
}

export interface BrowserNetworkEvent {
  timestamp: number;
  method: string;
  url: string;
  resourceType?: string;
  status?: number;
  error?: string;
  durationMs?: number;
  /** The size the server stated, when it stated one. */
  bytes?: number;
  cached?: boolean;
}

export interface BrowserConsoleEvent {
  timestamp: number;
  level: number;
  message: string;
  line?: number;
  source?: string;
}

interface BrowserNativeRequestEnvelope {
  requestId: string;
  appSessionId: string;
  browserSessionId: string;
  viewport?: BrowserViewport;
  /** How the agent's cursor looks on the page. */
  cursor?: AgentCursorLook | undefined;
}

type BrowserNativeTarget = { ref: string } | { x: number; y: number };

interface BrowserNativeConfirm {
  /** An agent's answer to what the page asks: OK when true. Unset on a navigation of the user's own. */
  confirm?: boolean | undefined;
}

export type BrowserNativeActionPayload =
  | ({ action: 'open'; url: string } & BrowserNativeConfirm)
  | ({ action: 'reload' | 'goBack' | 'goForward' } & BrowserNativeConfirm)
  | {
      action: 'snapshot' | 'changes' | 'network' | 'console' | 'close' | 'fillCredentials';
    }
  | { action: 'handOver'; userControl: boolean }
  | { action: 'resize'; viewport: BrowserViewport; viewportMode: BrowserViewportMode }
  | { action: 'colorScheme'; colorScheme: BrowserColorScheme }
  | { action: 'awaitViewport'; viewport: BrowserViewport }
  | {
      action: 'readPage';
      ref?: string;
      filter?: 'interactive' | 'all';
      maxChars?: number;
      offset?: number;
    }
  | { action: 'readText'; maxChars?: number; offset?: number }
  | { action: 'find'; query: string }
  | ({
      action: 'click';
      button?: 'left' | 'right' | 'middle';
      count?: number;
      modifiers?: string[];
    } & BrowserNativeTarget &
      BrowserNativeConfirm)
  | ({
      action: 'drag';
      to: BrowserNativeTarget;
    } & BrowserNativeTarget &
      BrowserNativeConfirm)
  | ({ action: 'hover' } & BrowserNativeTarget)
  | ({
      action: 'fill';
      ref: string;
      value: string;
      /** The chat's project folder, which a file for the page has to come from. */
      folder?: string;
    } & BrowserNativeConfirm)
  | ({ action: 'type'; text: string; ref?: string; submit?: boolean } & BrowserNativeConfirm)
  | ({ action: 'press'; key: string; repeat?: number } & BrowserNativeConfirm)
  | ({
      action: 'scroll';
      direction?: BrowserScrollDirection;
      pixels?: number;
    } & BrowserNativeTarget)
  | ({ action: 'inspect' } & ({ ref: string } | { selector: string }))
  | {
      action: 'screenshot';
      ref?: string;
      region?: BrowserBox;
      fullPage?: boolean;
      format?: 'jpeg' | 'png';
    }
  | {
      action: 'wait';
      text?: string;
      textGone?: string;
      ref?: string;
      selector?: string;
      urlIncludes?: string;
      waitMs?: number;
    }
  | { action: 'evaluate'; script: string };

export type BrowserNativeRequest = BrowserNativeRequestEnvelope & BrowserNativeActionPayload;

export type BrowserNativeAction = BrowserNativeActionPayload['action'];

interface BrowserNativeResultEnvelope {
  requestId: string;
  appSessionId: string;
  browserSessionId: string;
}

/** A site whose sign-in form is showing, and whether a login for it is saved. */
export interface BrowserSignIn {
  origin: string;
  saved: boolean;
}

export type BrowserNativeOkResult = BrowserNativeResultEnvelope & {
  ok: true;
  snapshot?: BrowserNativeSnapshot;
  /** For handOver, where main knows the page to be, asleep or not. */
  address?: Omit<BrowserNativeSnapshot, 'scroll'>;
  inspection?: BrowserElementInspection;
  networkEvents?: BrowserNetworkEvent[];
  consoleEvents?: BrowserConsoleEvent[];
  image?: string;
  mimeType?: 'image/jpeg' | 'image/png';
  /** What the reading tools show the agent; for a screenshot, its geometry. */
  text?: string;
  /** How many lines browser_find matched. */
  matches?: number;
  /** For a scroll in a direction, whether anything moved. */
  scrolled?: boolean | undefined;
  /** For fillCredentials, the site the user has not yet allowed a sign-in on: nothing was filled. */
  signIn?: BrowserSignIn | undefined;
};

type BrowserNativeErrorResult = BrowserNativeResultEnvelope & {
  ok: false;
  error: string;
};

export type BrowserNativeResult = BrowserNativeOkResult | BrowserNativeErrorResult;

export interface ElementSource {
  framework?: 'react' | 'vue' | 'svelte' | 'unknown';
  component?: string;
  componentChain?: string[];
  file?: string;
  line?: number;
  column?: number;
  confidence: 'exact' | 'attribute' | 'heuristic' | 'none';
}

export interface DesignAnchorAncestor {
  tag: string;
  component?: string;
  selector?: string;
}

export interface DesignStrokePoint {
  x: number;
  y: number;
}

export interface DesignSelectionScreenshot {
  base64: string;
  box: BrowserBox;
}

export interface DesignAnchor {
  id: string;
  kind: 'element' | 'region' | 'text';
  label: string;
  tag?: string;
  role?: string;
  name?: string;
  text?: string;
  box: BrowserBox;
  source?: ElementSource;
  screenshotPath?: string;
  strokes?: DesignStrokePoint[][];
  /** The mark's number in the composer, which the user writes as @1, @2. */
  mark?: number;
}

export interface DesignAnchorDetail {
  id: string;
  selector: string;
  selectorVerified: boolean;
  attributes: Record<string, string>;
  styles: Record<string, string>;
  ancestors: DesignAnchorAncestor[];
  html?: string;
}

/** A mark on a web page. */
export interface PageReference {
  kind: 'page';
  id: string;
  anchor: DesignAnchor;
  detail?: DesignAnchorDetail;
  url: string;
  title?: string;
  viewport?: BrowserViewport;
  scroll?: { x: number; y: number };
  screenshot?: DesignSelectionScreenshot;
  createdAt?: string;
}

/** Something the user marked for a prompt, told apart by where it is. */
export type DesignReference = PageReference | SimulatorReference;

export type PermissionOutcome =
  | 'proceed_once'
  | 'proceed_always'
  | 'proceed_auto_run'
  | 'proceed_auto_run_low'
  | 'proceed_auto_run_medium'
  | 'proceed_auto_run_high'
  | 'proceed_new_session'
  | 'proceed_new_session_low'
  | 'proceed_new_session_medium'
  | 'proceed_new_session_high'
  | 'proceed_edit'
  | 'refuse'
  | 'cancel';
