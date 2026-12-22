import type { SessionSummary } from './sessions.js';

/**
 * What agents may do in one Mac app. `ask` waits for the user's OK each time;
 * every later level includes the ones before it.
 */
export const COMPUTER_USE_LEVELS = ['ask', 'read', 'click', 'full'] as const;
export type ComputerUseLevel = (typeof COMPUTER_USE_LEVELS)[number];

/** The arrows an agent's cursor can be over the user's apps, besides DROIDEX's own. */
export const AGENT_CURSOR_ARROWS = {
  lavender: { fill: '#bbccff', rim: '#111318' },
  blue: { fill: '#4299ff', rim: '#111318' },
  light: { fill: '#508bff', rim: '#ffffff' },
} as const;
/**
 * Every look, in the order that agents at work together take them. `droidex` is
 * the glowing cursor of DROIDEX's browser.
 */
export const AGENT_CURSORS = ['droidex', 'blue', 'lavender', 'light'] as const;
export type AgentCursorLook = (typeof AGENT_CURSORS)[number];

export interface ComputerUseApp {
  bundleId: string;
  name: string;
  level: ComputerUseLevel;
}

/** A level an agent asked for, waiting for the user in Settings. */
export interface ComputerUseProposal extends ComputerUseApp {
  /** Who asked, as its cursor is named. */
  agent: string;
  reason: string;
}

export type ComputerUseCommand =
  | { type: 'computerUse.list' }
  | { type: 'computerUse.dismiss'; bundleId: string }
  | { type: 'computerUse.picture'; appSessionId: string; app: string }
  | { type: 'computerUse.setLevel'; app: ComputerUseApp }
  | { type: 'computerUse.setOthers'; level: ComputerUseLevel }
  | { type: 'computerUse.setCursor'; cursor: AgentCursorLook };

/** `running` are open apps with no level of their own yet. */
export interface ComputerUseAppsEvent {
  type: 'computerUse.apps';
  apps: ComputerUseApp[];
  /** The level of every app that is not in `apps`. */
  others: ComputerUseLevel;
  cursor: AgentCursorLook;
  proposed: ComputerUseProposal[];
  running: { bundleId: string; name: string }[];
}

/** An app a chat's agent works in, as its window looks now. Only the window that asked gets it. */
export interface ComputerUsePictureEvent {
  type: 'computerUse.picture';
  appSessionId: string;
  /** The app as it was asked for. */
  app: string;
  /** Who works there, as its cursor is named. */
  agent: string;
  /** Null when macOS gave none, or the agent has moved on to another app. */
  picture: {
    /** A data URL. */
    image: string;
    width: number;
    height: number;
    /** Where the agent last acted, as a share of the window's width and height. */
    cursor: { x: number; y: number } | null;
  } | null;
  /** macOS does not let DROIDEX picture other apps. */
  isRefused?: boolean;
}

/**
 * What a chat's agent is called beside its cursor: its harness, or the chat's
 * title while another chat of the same harness is also working.
 */
export function agentName(
  chat: SessionSummary,
  chats: readonly SessionSummary[],
  harness: string,
): string {
  const isShared = chats.some(
    (other) =>
      other.streaming &&
      other.provider === chat.provider &&
      other.appSessionId !== chat.appSessionId,
  );
  return (isShared && chat.title) || harness;
}
