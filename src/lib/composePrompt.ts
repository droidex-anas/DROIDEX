import type { SkillInfo, TranscriptEvent } from '@droidex/protocol';
import { hasCompleteAppBlock } from './appBlocks';
import { promptTools } from './appTools';
import { promptWords } from './promptContents';

export const VISUALIZE_COMMAND = {
  cmd: '/visualize',
  desc: 'Create an interactive in-chat App',
};

export function isVisualizeCommand(text: string): boolean {
  return /^\/visualize(?:\s|$)/i.test(text.trim());
}

// Re-attach /visualize for the payload sent to the session. The transcript
// peels it back off so the bubble matches the composer chip.
export function promptTextWithVisualize(text: string, visualizeSelected: boolean): string {
  if (!visualizeSelected || isVisualizeCommand(text)) return text;
  return `${VISUALIZE_COMMAND.cmd} ${text}`.trim();
}

const COMPACT_COMMANDS = new Set(['/compact', '/compaction', '/compression']);

// Compaction runs only when the draft holds nothing but the command. Staged
// skills, plugins, and files make the same words a prompt, so `/compact` with a
// file attached asks the agent about compaction rather than compacting the
// session and dropping what was staged for it.
export function runsAsCompactCommand(
  text: string,
  staged: { visualizeSelected: boolean; skillCount: number; fileCount: number },
): boolean {
  if (staged.visualizeSelected || staged.skillCount > 0 || staged.fileCount > 0) return false;
  return COMPACT_COMMANDS.has(text);
}

// Harness command names come from the provider catalog the composer already
// holds. Anything absent from it stays ordinary prompt text: an unknown catalog
// must not turn a path or prose into a guessed command.
export function isHarnessCommandPrompt(
  text: string,
  commands: readonly Pick<SkillInfo, 'name' | 'aliases'>[],
): boolean {
  const token = text.trimStart().split(/\s/, 1)[0] ?? '';
  if (!token.startsWith('/') || /^\/visualize$/i.test(token)) return false;
  const name = token.slice(1);
  return commands.some((command) => command.name === name || command.aliases?.includes(name));
}

export function responseFormatForPrompt(
  text: string,
  hasAppContext: boolean,
  harnessCommands: readonly Pick<SkillInfo, 'name' | 'aliases'>[] = [],
): 'app-create' | 'app-followup' | undefined {
  if (isVisualizeCommand(text)) return 'app-create';
  return hasAppContext && !isHarnessCommandPrompt(text, harnessCommands)
    ? 'app-followup'
    : undefined;
}

export function hasAppContextForTranscript(
  events: TranscriptEvent[],
  childSessionId: string | null,
): boolean {
  return events.some((event) => isAppContextEvent(event, childSessionId));
}

export function isAppContextEvent(event: TranscriptEvent, childSessionId: string | null): boolean {
  if (event.kind !== 'text' || event.author === 'user') return false;
  const belongsToTarget = childSessionId
    ? event.sourceSessionId === childSessionId
    : event.role === 'primary';
  return belongsToTarget && hasCompleteAppBlock(event.text ?? '');
}

// Builds the prompt text actually sent to a session from the raw user input plus
// the selected skills and @file mentions. Shared so the optimistic echo dedup
// can reconstruct the same composed string that gets persisted to history.
export function composePrompt(text: string, skillNames: string[], files: string[]): string {
  const parts: string[] = [];
  if (skillNames.length === 1) parts.push(`/${skillNames[0]}${text ? ` ${text}` : ''}`);
  else if (skillNames.length > 1)
    parts.push(`Use these skills: ${skillNames.map((s) => `"${s}"`).join(', ')}.`);
  if (text && skillNames.length !== 1) parts.push(text);
  let composed = parts.join('\n\n');
  if (files.length) {
    const mentions = files.map((f) => `@${f}`).join(' ');
    composed = composed ? `${composed}\n\n${mentions}` : mentions;
  }
  return composed;
}

export function parseSlashSkillInvocation(
  text: string,
  skills: readonly { name: string }[],
): { skillName: string; prompt: string } | undefined {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return undefined;
  const skill = skills.find((candidate) => candidate.name.toLowerCase() === match[1].toLowerCase());
  if (!skill) return undefined;
  return { skillName: skill.name, prompt: match.at(2)?.trim() ?? '' };
}

/** How a skill picked mid-sentence is written into the prompt: its slash name as inline code. */
export function inlineSkillToken(name: string): string {
  return `\`/${name}\``;
}

/** The skill an inline code span such as `` `/review` `` names, or null. */
export function inlineSkillName(code: string): string | null {
  return /^`\/([^`\s]+)`$/.exec(code)?.[1] ?? null;
}

// Fenced code is literal text, so a name written inside it names nothing. The
// fence may sit in a quote or a list, behind their markers.
const FENCED_CODE =
  /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})[\s\S]*?(?:^[ \t>]*\1|(?![\s\S]))/gm;
// One backtick each side: a name in ``double`` backticks is code, as the
// draft's markdown reads it, and an escaped backtick opens no code at all. A
// backslash that is itself escaped escapes nothing.
const INLINE_SKILL = /(?<![`\\])(?:\\\\)*`\/([^`\s]+)`(?!`)/g;

/** The skills a text names inline, in the order it first names them. */
export function skillsNamedInline<T extends { name: string }>(
  text: string,
  skills: readonly T[],
): T[] {
  const named: T[] = [];
  for (const [, name] of text.replace(FENCED_CODE, '').matchAll(INLINE_SKILL)) {
    const skill = skills.find((candidate) => candidate.name === name);
    if (skill && !named.includes(skill)) named.push(skill);
  }
  return named;
}

const RESERVED_SLASH = new Set([
  'visualize',
  'bug',
  'feedback',
  'model',
  'spec',
  'settings',
  ...[...COMPACT_COMMANDS].map((cmd) => cmd.slice(1)),
]);

function afterSlash(text: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^/${escaped}(?:\\s+|$)([\\s\\S]*)`, 'i').exec(text.trim());
  return match ? match[1] : null;
}

// Inverse of promptTextWithTools + promptTextWithVisualize + composePrompt: chips
// in, slash text out.
export function promptDisplayParts(
  text: string,
  skills?: readonly string[],
): { text: string; skills: string[]; visualize: boolean; tools: SkillInfo[] } {
  let body = text;
  let visualize = false;
  let names = skills?.length ? [...skills] : [];

  const vis = afterSlash(body, 'visualize');
  if (vis !== null) {
    visualize = true;
    body = vis;
  }

  // Only the quoted list composePrompt emits. "Use these skills: documentation."
  // is ordinary user text and must stay in the bubble.
  const multi = /^Use these skills: ("[^"]+"(?:, "[^"]+")*)\.(?:\n\n([\s\S]*))?$/.exec(body);
  if (multi) {
    if (names.length === 0) {
      names = [...multi[1].matchAll(/"([^"]+)"/g)].flatMap((m) => (m[1] ? [m[1]] : []));
    }
    body = multi.at(2) ?? '';
  } else if (names.length > 0) {
    for (const skill of names) {
      const rest = afterSlash(body, skill);
      if (rest !== null) {
        body = rest;
        break;
      }
    }
  } else {
    const slash = /^\/([A-Za-z][\w-]*)\s*([\s\S]*)$/.exec(body.trim());
    if (slash && !RESERVED_SLASH.has(slash[1].toLowerCase())) {
      names = [slash[1]];
      body = slash[2];
    }
  }

  if (!visualize) {
    const rest = afterSlash(body, 'visualize');
    if (rest !== null) {
      visualize = true;
      body = rest;
    }
  }

  // A skill named in the sentence shows there, where it was written, and not
  // again as a chip above it.
  const chips = names.filter((name) => !body.includes(inlineSkillToken(name)));
  return { ...promptTools(body), skills: chips, visualize };
}

export function promptDisplayText(text: string, skills?: readonly string[]): string {
  const display = promptDisplayParts(promptWords(text), skills);
  return (
    display.text.replace(/\s+/g, ' ').trim() ||
    [
      display.visualize ? 'Visualize' : '',
      ...display.tools.map((tool) => tool.name),
      ...display.skills,
    ]
      .filter(Boolean)
      .join(', ')
  );
}
