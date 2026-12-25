import type { SecretService, SecretStatus } from '@droidex/protocol';
import { desktopApi, isRemoteClient } from './desktop';
import type { PendingSecret } from '../hooks/storeSessionInteractions';

/** What a secret of this service is called in a sentence: "needs a GitHub token". */
export const SECRET_SERVICE_NOUN: Record<SecretService, string> = {
  github: 'a GitHub token',
  openai: 'an OpenAI API key',
  anthropic: 'an Anthropic API key',
  npm: 'an npm token',
  factory: 'a Factory API key',
  figma: 'a Figma token',
  other: 'a secret',
};

export const SECRET_SERVICE_NAME: Record<SecretService, string> = {
  github: 'GitHub',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  npm: 'npm',
  factory: 'Factory',
  figma: 'Figma',
  other: 'Other',
};

/** Where the user makes a secret of this service, opened from the paste card. */
export const SECRET_SERVICE_TOKEN_PAGE: Partial<Record<SecretService, string>> = {
  github: 'https://github.com/settings/personal-access-tokens/new',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://platform.claude.com/settings/keys',
  npm: 'https://docs.npmjs.com/creating-and-viewing-access-tokens',
  factory: 'https://app.factory.ai/settings/api-keys',
  // Personal access tokens are under Settings › Security.
  figma: 'https://www.figma.com/settings',
};

export const SECRET_STATUS: Record<SecretStatus, { label: string; tone: 'danger' | 'neutral' }> = {
  working: { label: 'Working', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'danger' },
  invalid: { label: 'Not working', tone: 'danger' },
  unchecked: { label: 'Not checked', tone: 'neutral' },
};

// Arguments are shown the way a shell would need them quoted, so what the
// user reads is exactly what runs: one word per argument, nothing joined.
// Invisible characters (newlines, right-to-left marks, zero-width and
// non-breaking spaces) are spelled out, so no argument can hide or reorder
// the ones around it.
export function quoted(arg: string): string {
  if (arg !== '' && /^[\w@%+=:,./-]+$/u.test(arg)) return arg;
  const visible = arg
    .replaceAll('\\', '\\\\')
    .replace(
      /(?! )[\p{C}\p{Z}\p{Mn}\p{Me}]/gu,
      (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
    );
  return `'${visible.replaceAll("'", `'\\''`)}'`;
}

/** Names in a sentence: "A, B and C". */
export function listed(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** One line naming what a waiting secret card asks of the user, for lists and inboxes. */
export function secretAsk(secret: PendingSecret): string {
  switch (secret.kind) {
    case 'request':
      return `Needs ${SECRET_SERVICE_NOUN[secret.service]} · ${secret.reason}`;
    case 'run':
      return `Run ${secret.argv.map(quoted).join(' ')} with ${[...secret.secrets, ...(secret.stdin ? [secret.stdin] : [])].join(', ')}`;
    case 'connection':
      return `Use ${secret.name} with ${secret.host}`;
    case 'sign-in':
      return `Sign in to ${new URL(secret.origin).host}`;
  }
}

/** Whether the card asks for a yes to one step rather than for something to be typed. */
export function isSecretApproval(card: { kind: PendingSecret['kind'] }): boolean {
  return card.kind === 'run' || card.kind === 'connection';
}

/**
 * The desktop app's secret vault. Only the DROIDEX window on the Mac has it: a
 * remote browser, or the renderer outside Electron, can show a secret card but
 * never answer one, so a value can only be typed where it is stored.
 */
export function secretVault() {
  if (isRemoteClient()) return undefined;
  return desktopApi()?.secrets;
}

// The shortest value the vault accepts: shorter ones would make the output
// scrubber blank out ordinary words.
export const SECRET_MIN_LENGTH = 8;

/** The notification target that opens the cards of agents outside DROIDEX instead of a chat. */
export const OUTSIDE_SECRETS_NOTIFICATION = 'droidex:outside-secrets';
