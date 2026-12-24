import { isRecord, type SkillLocation, type SkillInfo } from '@droidex/protocol';
import { isAbsolute } from 'node:path';

export function droidCatalogItems(values: unknown[]): SkillInfo[] {
  return values.map((value) => {
    if (!isRecord(value)) throw new Error('Droid returned an invalid skill catalog entry.');
    const name = requiredString(value.name, 'name');
    const filePath = requiredString(value.filePath, `path for ${name}`);
    const location = skillLocation(value.location);
    return {
      provider: 'droid',
      kind: 'skill',
      name,
      description: typeof value.description === 'string' ? value.description : '',
      scope: { project: 'repo', personal: 'user', builtin: 'system' }[location],
      execution: 'harness',
      location,
      filePath,
      ...(typeof value.enabled === 'boolean' ? { enabled: value.enabled } : {}),
      ...(typeof value.userInvocable === 'boolean' ? { userInvocable: value.userInvocable } : {}),
      ...(typeof value.version === 'string' ? { version: value.version } : {}),
    };
  });
}

// The composer runs these itself before a prompt reaches the harness, so a
// custom command sharing one of their names could never execute. `fast` is
// not one of them for Droid: the composer only intercepts it for providers
// with a real fast mode, which Droid does not offer.
const CLIENT_OWNED_COMMANDS = new Set([
  'usage',
  'bug',
  'feedback',
  'side',
  'btw',
  'compact',
  'compaction',
  'compression',
]);

// Droid's daemon lists every custom slash command — Markdown templates and
// executable scripts both resolve when their `/name args` text streams in —
// but not where one was defined, so they surface as personal entries.
export function droidCommandItems(values: unknown[]): SkillInfo[] {
  return values.flatMap((value) => {
    if (!isRecord(value)) throw new Error('Droid returned an invalid command catalog entry.');
    const name = requiredString(value.name, 'name');
    if (CLIENT_OWNED_COMMANDS.has(name.toLowerCase())) return [];
    return [
      {
        provider: 'droid' as const,
        kind: 'command' as const,
        name,
        description: typeof value.description === 'string' ? value.description : '',
        scope: 'user',
        ...(typeof value.argumentHint === 'string' && value.argumentHint.trim()
          ? { argumentHint: value.argumentHint }
          : {}),
        execution: 'harness' as const,
        location: 'personal' as const,
        filePath: `droid://command/${name}`,
        enabled: true,
        userInvocable: true,
      },
    ];
  });
}

function skillLocation(value: unknown): SkillLocation {
  if (value === 'project' || value === 'personal' || value === 'builtin') return value;
  throw new Error('Droid returned an invalid skill location.');
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`Droid returned a skill without a valid ${field}.`);
  return value;
}

// The commands that carry a prompt, and so may carry the rows staged with it.
const MENTION_COMMANDS = new Set(['session.send', 'session.create', 'browser.design.sendPrompt']);

/**
 * Whether a harness would read the prompt as a command. A prompt that opens with
 * a path (`/Users/me/notes.md`) has a second slash in its first word, and is prose.
 */
export function isSlashCommand(prompt: string): boolean {
  return /^\s*\/[^\s/]+(?:\s|$)/.test(prompt);
}

export function assertValidMentions(command: object & { mentions?: unknown }): void {
  if (
    !('type' in command) ||
    !MENTION_COMMANDS.has(String(command.type)) ||
    !Array.isArray(command.mentions)
  )
    throw new Error('Mentions are only valid on a session or design prompt.');
  for (const mention of command.mentions) {
    if (
      !isRecord(mention) ||
      (mention.kind !== 'skill' && mention.kind !== 'app' && mention.kind !== 'plugin') ||
      typeof mention.name !== 'string' ||
      !mention.name.trim() ||
      (mention.path !== undefined && typeof mention.path !== 'string')
    )
      throw new Error('Invalid provider mention.');
    const path = mention.path;
    if (path === undefined) continue;
    if (mention.kind === 'skill' && !isAbsolute(path))
      throw new Error('Skill mentions require an absolute path.');
    if (
      mention.kind !== 'skill' &&
      (!path.startsWith(`${mention.kind}://`) || path === `${mention.kind}://`)
    )
      throw new Error('App and plugin mentions require their catalog invocation path.');
  }
}
