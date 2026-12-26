import type { SecretService, SecretStatus } from '@droidex/protocol';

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
