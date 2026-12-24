import type { SkillInfo, TranscriptEvent } from '@droidex/protocol';
import { hasCompleteAppBlock } from './appBlocks';
import { promptTools } from './appTools';
import { promptContents, promptWords } from './promptContents';

export const VISUALIZE_COMMAND = {
  cmd: '/visualize',
  desc: 'Create an interactive in-chat App',
};

export function isVisualizeCommand(text: string): boolean {
  return /^\/visualize(?:\s|$)/i.test(text.trim());
}

export const VISUALIZE_SKILL = { name: VISUALIZE_COMMAND.cmd.slice(1) };

/** Whether the typed words ask for a visualization, at their start or mid-sentence. */
export function asksToVisualize(text: string): boolean {
  const words = promptContents(text).text;
  return isVisualizeCommand(words) || skillsNamedInline(words, [VISUALIZE_SKILL]).length > 0;
}

/** A returned prompt's opening /visualize as the chip the draft can draw in its text. */
export function visualizeAsChip(text: string): string {
  return isVisualizeCommand(text)
    ? text.trim().replace(/^\/visualize/i, inlineSkillToken(VISUALIZE_SKILL.name))
    : text;
}

// Re-attach /visualize for the payload sent to the session. The transcript
// peels it back off so the bubble matches the composer chip.
export function promptTextWithVisualize(text: string, visualizeSelected: boolean): string {
  if (!visualizeSelected || asksToVisualize(text)) return text;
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
  if (asksToVisualize(text)) return 'app-create';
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
// A skill the words already name mid-sentence is left there alone: naming it
// again up front would cut it off from the part of the prompt it is for.
export function composePrompt(text: string, skillNames: string[], files: string[]): string {
  const leading = skillNames.filter((name) => !namesSkillInline(text, name));
  const parts: string[] = [];
  if (leading.length === 1) parts.push(`/${leading[0]}${text ? ` ${text}` : ''}`);
  else if (leading.length > 1)
    parts.push(`Use these skills: ${leading.map((s) => `"${s}"`).join(', ')}.`);
  if (text && leading.length !== 1) parts.push(text);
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

/** What the chip of a skill named mid-sentence reads. */
export function inlineSkillLabel(name: string): string {
  return name === VISUALIZE_SKILL.name ? 'Visualize' : name;
}

// Fenced code is literal text, so a name written inside it names nothing. The
// fence may sit in a quote or a list, behind their markers.
const FENCED_CODE =
  /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})[\s\S]*?(?:^[ \t>]*\1|(?![\s\S]))/gm;
// One backtick each side: a name in ``double`` backticks is code, as the
// draft's markdown reads it, and an escaped backtick opens no code at all. A
// backslash that is itself escaped escapes nothing.
const INLINE_SKILL = /(?<![`\\])(?:\\\\)*`\/([^`\s]+)`(?!`)/g;

/** Whether a skill named right after `before` would be read as one, not as code. */
export function canNameSkillAfter(before: string): boolean {
  return `${before}\u0000`.replace(FENCED_CODE, '').endsWith('\u0000');
}

/** `text` with every inline mention of the skill taken out; fenced code is left alone. */
export function withoutInlineSkill(text: string, name: string): string {
  const token = inlineSkillToken(name);
  let kept = '';
  let from = 0;
  const prose = (end: number) =>
    text.slice(from, end).replaceAll(`${token} `, '').replaceAll(token, '');
  for (const fence of text.matchAll(FENCED_CODE)) {
    kept += prose(fence.index) + fence[0];
    from = fence.index + fence[0].length;
  }
  return kept + prose(text.length);
}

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

function namesSkillInline(text: string, name: string): boolean {
  return (
    text.includes(inlineSkillToken(name)) &&
    skillsNamedInline(promptContents(text).text, [{ name }]).length > 0
  );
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
// in, slash text out. A prompt read back from history does not say which skill it
// invoked, so its opening `/name` is one when the harness knows that name. Until
// a catalog has landed (`known` is absent) the shape of a command decides, except
// in a prompt whose skills were recorded as it was sent.
export function promptDisplayParts(
  text: string,
  skills?: readonly string[],
  known?: ReadonlySet<string> | null,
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
    const slash = /^\/([A-Za-z][\w:.-]*)(?:\s+([\s\S]*))?$/.exec(body.trim());
    if (
      slash &&
      !RESERVED_SLASH.has(slash[1].toLowerCase()) &&
      (known?.has(slash[1]) ?? skills === undefined)
    ) {
      names = [slash[1]];
      body = slash.at(2) ?? '';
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
  const chips = names.filter((name) => !namesSkillInline(body, name));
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
