// Agent secrets: an agent asks for a token, the user pastes it in the desktop
// app, and DROIDEX runs commands with it without the agent ever reading it.
// Saved secrets belong to the app, not to a chat or harness: any agent in
// DROIDEX can name one, and every run that uses one waits for the user.
// Nothing in this file carries a secret's value: values live only in Electron
// main and cross to the sidecar on its private process channel for one
// approved run.

export const SECRET_SERVICES = [
  'github',
  'openai',
  'anthropic',
  'npm',
  'factory',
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

/** `granted` carries the name the agent should use: a picked saved secret keeps its own. */
export type SecretDecision =
  | { kind: 'granted'; name: string }
  | { kind: 'declined' }
  | { kind: 'approved' };
