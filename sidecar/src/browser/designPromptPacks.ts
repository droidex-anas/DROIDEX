import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SimulatorSource } from '@droidex/protocol';
import { browserDesignReferenceDir } from './browserPaths.js';
import { redactBrowserUrl } from './browserUrl.js';
import type {
  DesignPromptPack,
  StoredDesignReference,
  StoredPageReference,
  StoredSimulatorReference,
} from './types.js';

export interface WriteDesignPromptPackOptions {
  appSessionId: string;
  instruction: string;
  references: StoredDesignReference[];
  baseDir?: string;
  now?: () => Date;
}

export async function writeDesignPromptPack(
  options: WriteDesignPromptPackOptions,
): Promise<{ pack: DesignPromptPack; path: string }> {
  const createdAt = (options.now?.() ?? new Date()).toISOString();
  const pack: DesignPromptPack = {
    appSessionId: options.appSessionId,
    createdAt,
    instruction: options.instruction,
    // The agent reads the pack, so its pages go by their redacted addresses.
    references: options.references.map((reference) =>
      reference.kind === 'page'
        ? { ...reference, url: redactBrowserUrl(reference.url) }
        : reference,
    ),
  };
  const dir = browserDesignReferenceDir(options.appSessionId, options.baseDir);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `pack-${createdAt.replace(/[:.]/g, '-')}.json`);
  await writeFile(path, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
  return { pack, path };
}

// First line of every design prompt. Used both as the human-facing header and
// as a content marker so other layers (transcript display, tool-policy scoping)
// can recognize a design turn from the prompt text alone.
const DESIGN_PROMPT_HEADER = 'Design Mode reference pack:';

export function isDesignPrompt(text: string): boolean {
  return text.startsWith(DESIGN_PROMPT_HEADER);
}

export function formatDesignPrompt(
  packPath: string,
  instruction: string,
  references: StoredDesignReference[],
): string {
  const page = references.find((reference) => reference.kind === 'page');
  const onSimulator = references.some((reference) => reference.kind === 'simulator');
  return [
    DESIGN_PROMPT_HEADER,
    ...(page || !onSimulator
      ? [`- URL: ${sanitizeInline(redactBrowserUrl(page?.url ?? 'about:blank'))}`]
      : []),
    `- References JSON: ${packPath}`,
    '',
    'Anchored references (the user writes a numbered one as @1, @2):',
    ...references.map(formatReferenceLine),
    '',
    'Call the design_reference tool with an @id for everything known about it.',
    '',
    DESIGN_MODE_GUIDANCE,
    ...(onSimulator ? [SIMULATOR_GUIDANCE] : []),
    '',
    'User instruction:',
    instruction,
  ].join('\n');
}

// Kept as the last block before the user instruction so it stays close to the
// request without breaking the `Design Mode reference pack:` / `User
// instruction:` markers the transcript display parser relies on.
const DESIGN_MODE_GUIDANCE = [
  'How to work in Design Mode:',
  '- Scope: change only the design/UI of the referenced elements and the code that renders them. Do not modify backend, data models, APIs, or business logic, and do not spawn subagents to do so. If the requested result truly needs a backend or data change, stop and tell the user exactly what is needed and why, then wait for their go-ahead. Stay on design until the user says otherwise.',
  '- Before writing code, pick one clear visual idea. Avoid AI slop: purple gradients, Inter/Roboto/Arial defaults, generic cards, sparkles, emoji icons, glassmorphism/glow. Use real content, ASCII punctuation, no em dashes. Vary the style to fit this product rather than reusing one default look.',
].join('\n');

const SIMULATOR_GUIDANCE = [
  'How to work on marks from the iOS Simulator:',
  '- Change the view the mark names, at its source. A likely source is a guess, so read the code around it first; other places it may come from are listed after it.',
  '- When a mark gives a definition, the view is reused: changing the definition changes every use, and changing the source changes only this one. Say which you changed.',
  '- When a mark gives a use, its source is reused code: changing the source changes every use, and what is only for this one, such as its words, is set at the use.',
  '- Then build and run with simulator_run, go back to the same screen, and compare it with the crop.',
].join('\n');

// Strings from a page or an app (labels, selectors, component names, paths) are
// attacker-influenced via its content. Collapse control characters and
// newlines so they cannot break out of their line and inject prompt structure.
function sanitizeInline(value: string, max = 500): string {
  const cleaned = value
    .replace(/[^\u0020-\u007E\u0080-\uFFFF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

function formatReferenceLine(reference: StoredDesignReference): string {
  const anchor = reference.anchor;
  const mark = Number.isInteger(anchor.mark) ? `@${String(anchor.mark)}: ` : '';
  const parts = [
    `- ${mark}${sanitizeInline(reference.id)} (${sanitizeInline(anchor.kind)}) ${sanitizeInline(anchor.label)}`,
  ];
  if (reference.kind === 'simulator') parts.push(...simulatorParts(reference));
  else parts.push(...pageParts(reference));
  if (anchor.screenshotPath) parts.push(`crop=${sanitizeInline(anchor.screenshotPath)}`);
  return parts.join(' | ');
}

function pageParts(reference: StoredPageReference): string[] {
  const parts: string[] = [];
  if (reference.detail?.selector) {
    parts.push(
      `selector=${sanitizeInline(reference.detail.selector)}${reference.detail.selectorVerified ? ' [verified]' : ''}`,
    );
  }
  const source = reference.anchor.source;
  if (source?.component) {
    const file = source.file ? sanitizeInline(source.file) : '';
    parts.push(
      `component=${sanitizeInline(source.component)}${file ? ` (${file}${source.line ? `:${String(source.line)}` : ''})` : ''}`,
    );
  }
  return parts;
}

function simulatorParts({
  device,
  app,
  element,
  source,
  candidates,
}: StoredSimulatorReference): string[] {
  const parts = [
    `device=${sanitizeInline(`${device.name}, ${device.runtime}`)}`,
    `app=${sanitizeInline(`${app.name} (${app.bundleId})`)}`,
  ];
  if (element) {
    const { role, label, value, identifier } = element;
    parts.push(
      `element=${sanitizeInline([role, label, value, identifier].filter(Boolean).join(', '))}`,
    );
  }
  if (source) {
    parts.push(`source=${sourceText(source)} [${source.confidence}]`);
    if (source.definition)
      parts.push(
        `definition=${sanitizeInline(source.definition.file)}:${String(source.definition.line)} [changes every use]`,
      );
    if (source.use) parts.push(`use=${sanitizeInline(source.use.file)}:${String(source.use.line)}`);
  }
  if (candidates.length > 0) parts.push(`could also be=${candidates.map(sourceText).join('; ')}`);
  return parts;
}

function sourceText({ component, file, line }: SimulatorSource): string {
  return `${sanitizeInline(component)} (${sanitizeInline(file)}:${String(line)})`;
}
