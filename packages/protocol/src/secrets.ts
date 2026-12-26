// Agent secrets: an agent asks for a token, the user pastes it in the desktop
// app, and DROIDEX runs commands with it without the agent ever reading it.
// Saved secrets belong to the app, not to a chat or harness: any agent in
// DROIDEX can name one, and every run that uses one waits for the user.
// Nothing in this file carries a secret's value: values live only in Electron
// main and cross to the sidecar on its private process channel for one
// approved run. A program that needs a key in its config gets a stand-in, and
// main puts the value on its requests itself.

export const SECRET_SERVICES = [
  'github',
  'openai',
  'anthropic',
  'npm',
  'factory',
  'figma',
  'other',
] as const;
export type SecretService = (typeof SECRET_SERVICES)[number];

export const SECRET_STATUSES = ['working', 'expired', 'invalid', 'unchecked'] as const;
export type SecretStatus = (typeof SECRET_STATUSES)[number];

/** What the renderer and the agent may know about a saved secret. */
export interface SecretSummary {
  id: string;
  /** The environment variable name agents use, unique across the vault. */
  name: string;
  label: string;
  service: SecretService;
  status: SecretStatus;
  createdAt: number;
  lastUsedAt?: number;
  checkedAt?: number;
  expiresAt?: number;
  /** Sites the user lets programs use it with, as origins. */
  usedWith: string[];
}

/** An agent asking for a secret; drawn as the paste card. */
export interface SecretRequest {
  appSessionId: string;
  requestId: string;
  /** The environment variable name the agent will use. */
  name: string;
  /** The agent's short name for it, saved as its label: "GitHub token for releases". */
  label: string;
  service: SecretService;
  /** The agent's own words, shown quoted and attributed to it. */
  reason: string;
  /** Saved secrets the user can pick instead of pasting, same service first. */
  saved: SecretSummary[];
  /**
   * Set when the agent passed on a value it says the user pasted, which main
   * holds until they say yes: its last characters, for the user to recognize.
   */
  pastedEnding?: string;
}

/** An agent asking to run one command with secrets; drawn as the run card. */
export interface SecretRun {
  appSessionId: string;
  requestId: string;
  argv: string[];
  /** argv[0] resolved through PATH: the program that will actually run. */
  resolvedPath: string;
  /** Names injected as environment variables. */
  secrets: string[];
  /** The one name written to the command's stdin, if any. */
  stdin?: string;
  cwd: string;
  /** Plain-language warnings the card shows above the buttons. */
  warnings: string[];
}

/** An agent asking to let programs use a saved secret with one site; drawn as the connection card. */
export interface SecretConnection {
  appSessionId: string;
  requestId: string;
  name: string;
  /** The only site the value would ever be sent to, as main reads it. */
  host: string;
  warnings: string[];
}

/** An agent stopped at a site's sign-in form in DROIDEX's browser; drawn as the sign-in card. */
export interface SignInRequest {
  appSessionId: string;
  requestId: string;
  /** The page's own origin, as main reads it; never the agent's word for it. */
  origin: string;
  /** A login for this site is already saved. */
  saved: boolean;
}

/**
 * `granted` carries the name the agent should use: a picked saved secret keeps
 * its own. `signed-in` means there is nothing left to fill: the user signed in on
 * the page, or imported their sign-in from another browser, which takes a reload.
 */
export type SecretDecision =
  | { kind: 'granted'; name: string }
  | { kind: 'declined' }
  | { kind: 'approved' }
  | { kind: 'signed-in'; reload: boolean };

// ---- Agents outside DROIDEX ----
// A Claude Code or Codex CLI in the user's own terminal, connected in
// Settings → Passwords & keys, uses the same tools on a loopback endpoint. Its cards
// belong to no chat: they are drawn in their own sheet, named by the client
// the user created.

// Same list as HARNESS_NAMES in electron/agentSecretClients.cjs.
export const OUTSIDE_AGENT_HARNESSES = ['claude', 'codex'] as const;
/** The MCP server names the setup puts in the harness's own config. */
export const OUTSIDE_SECRETS_SERVER = 'droidex-secrets';
export const OUTSIDE_CHATS_SERVER = 'droidex-chats';
export type OutsideAgentHarness = (typeof OUTSIDE_AGENT_HARNESSES)[number];

/** Bot asks as an outside agent does, since no window lists its own chat. */
export const BOT_AGENT_ID = 'bot';

/** Who asked: the connection, and the harness's name. */
export interface OutsideAgent {
  id: string;
  name: string;
}

/**
 * Whether a connected agent may use DROIDEX chats, and if so the highest
 * autonomy it may start or reach one at.
 */
export const OUTSIDE_CHAT_ACCESS = ['none', 'off', 'low', 'medium', 'high'] as const;
export type OutsideChatAccess = (typeof OUTSIDE_CHAT_ACCESS)[number];

/** An agent as main identifies it from its token, with what it may do with chats. */
export interface OutsideClient extends OutsideAgent {
  chatAccess: OutsideChatAccess;
}

/** A connected harness, as Settings lists it. */
export interface OutsideAgentSummary {
  harness: OutsideAgentHarness;
  connectedAt: number;
  lastUsedAt?: number;
  chatAccess: OutsideChatAccess;
  /** False for a connection made before chats could be reached: its harness has only the secret tools. */
  chatToolsInstalled: boolean;
}

/** What an outside agent is waiting on. */
export type OutsideSecretCard =
  | ({ kind: 'request'; agent: OutsideAgent } & Omit<SecretRequest, 'appSessionId'>)
  | ({ kind: 'run'; agent: OutsideAgent } & Omit<SecretRun, 'appSessionId'>)
  | ({ kind: 'connection'; agent: OutsideAgent } & Omit<SecretConnection, 'appSessionId'>);
