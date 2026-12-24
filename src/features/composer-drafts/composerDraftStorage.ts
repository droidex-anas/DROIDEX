import { PROVIDER_KINDS, type SkillInfo } from '@droidex/protocol';
import { isDurableAttachmentPath } from '../../lib/fileKind';
import { getLocalStorage } from '../../lib/localStorage';
import {
  composerDraftIsEmpty,
  composerDraftTextChars,
  MAX_PERSISTED_DRAFT_ITEMS,
  MAX_PERSISTED_DRAFT_TEXT_CHARS,
  type ComposerDraft,
  type ComposerDrafts,
} from './composerDrafts';

const STORAGE_KEY = 'droid-composer-drafts';
const MAX_STORED_CHARS = 256 * 1024;
const SKILL_KINDS = ['skill', 'command', 'app', 'plugin'] as const;
const SKILL_EXECUTIONS = ['client', 'harness'] as const;
const SKILL_LOCATIONS = ['project', 'personal', 'builtin'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function oneOf<T>(options: readonly T[], value: unknown): value is T {
  return options.some((option) => Object.is(option, value));
}

function sequence(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cleanPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return null;
  // Draft persistence is metadata only. A data URL means corrupted or hostile input.
  return /^data:/i.test(value) ? null : value;
}

function cleanArray<Item>(value: unknown, clean: (item: unknown) => Item | null): Item[] | null {
  if (!Array.isArray(value) || value.length > MAX_PERSISTED_DRAFT_ITEMS) return null;
  const items = value.map(clean);
  return items.every((item) => item !== null) ? items : null;
}

function cleanPathItem(value: unknown): { path: string; sequence: number } | null {
  if (!isRecord(value)) return null;
  const path = cleanPath(value.path);
  const seq = sequence(value.sequence);
  return path === null || seq === null ? null : { path, sequence: seq };
}

function cleanImage(value: unknown): ComposerDraft['images'][number] | null {
  const item = cleanPathItem(value);
  return item && isRecord(value) && typeof value.id === 'string' && value.id.length > 0
    ? { ...item, id: value.id }
    : null;
}

function cleanPastedFile(value: unknown): ComposerDraft['pastedFiles'][number] | null {
  const image = cleanImage(value);
  if (!image || !isRecord(value) || typeof value.name !== 'string') return null;
  // An empty name on a durable object path is the sentinel asking FileChip to
  // resolve the object's stored original name.
  if (value.name.length === 0 && !isDurableAttachmentPath(image.path)) return null;
  return { ...image, name: value.name };
}

function cleanPastedText(value: unknown): ComposerDraft['pastedTexts'][number] | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.text !== 'string') {
    return null;
  }
  if (value.id.length === 0) return null;
  return { id: value.id, text: value.text, ...(value.quoted === true ? { quoted: true } : {}) };
}

function cleanIcon(value: unknown): SkillInfo['icon'] | null {
  if (!isRecord(value)) return null;
  const cleanUrl = (url: unknown) =>
    typeof url === 'string' && url.length <= 2048 && !/^data:/i.test(url) ? url : null;
  const url = cleanUrl(value.url);
  if (url) return { url };
  const path = cleanUrl(value.path);
  if (path) return { path };
  return typeof value.host === 'string' && value.host.length <= 512 ? { host: value.host } : null;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : undefined;
}

function cleanSkillBase(value: unknown): SkillInfo | null {
  if (
    !isRecord(value) ||
    !oneOf(PROVIDER_KINDS, value.provider) ||
    !oneOf(SKILL_KINDS, value.kind) ||
    !oneOf(SKILL_EXECUTIONS, value.execution) ||
    !oneOf(SKILL_LOCATIONS, value.location) ||
    typeof value.name !== 'string' ||
    typeof value.description !== 'string' ||
    typeof value.filePath !== 'string'
  ) {
    return null;
  }
  return {
    provider: value.provider,
    kind: value.kind,
    name: value.name,
    description: value.description,
    execution: value.execution,
    location: value.location,
    filePath: value.filePath,
  };
}

function cleanSkill(value: unknown): SkillInfo | null {
  const skill = cleanSkillBase(value);
  if (!skill || !isRecord(value)) return null;
  for (const field of ['displayName', 'scope', 'argumentHint', 'brandColor', 'version'] as const) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== 'string') return null;
    Object.assign(skill, { [field]: value[field] });
  }
  for (const field of ['enabled', 'userInvocable'] as const) {
    if (value[field] === undefined) continue;
    if (typeof value[field] !== 'boolean') return null;
    Object.assign(skill, { [field]: value[field] });
  }
  const aliases = strings(value.aliases);
  if (value.aliases !== undefined && !aliases) return null;
  if (aliases) skill.aliases = aliases;
  if (value.icon !== undefined) {
    const icon = cleanIcon(value.icon);
    if (!icon) return null;
    skill.icon = icon;
  }
  return skill;
}

function cleanDraft(key: string, value: unknown): ComposerDraft | null {
  if (!isRecord(value) || typeof value.text !== 'string') return null;
  // Drafts written before pasted texts were kept apart have no list of them.
  const pastedTexts = cleanArray(value.pastedTexts ?? [], cleanPastedText);
  const attachedFiles = cleanArray(value.attachedFiles, cleanPathItem);
  const images = cleanArray(value.images, cleanImage);
  const pastedFiles = cleanArray(value.pastedFiles, cleanPastedFile);
  const activeSkills = cleanArray(value.activeSkills, cleanSkill);
  const nextSequence = sequence(value.nextSequence);
  if (
    !pastedTexts ||
    !attachedFiles ||
    !images ||
    !pastedFiles ||
    !activeSkills ||
    nextSequence === null
  ) {
    return null;
  }
  const draft: ComposerDraft = {
    text: value.text,
    pastedTexts,
    attachedFiles,
    images,
    pastedFiles,
    activeSkills,
    visualizeSelected: value.visualizeSelected === true,
    nextSequence,
  };
  if (composerDraftTextChars(draft) > MAX_PERSISTED_DRAFT_TEXT_CHARS) return null;
  return composerDraftIsEmpty(draft) || key.length <= 5 ? null : draft;
}

function validKey(key: string): boolean {
  let prefix: string | null = null;
  if (key.startsWith('chat:')) prefix = 'chat:';
  else if (key.startsWith('draft:')) prefix = 'draft:';
  return prefix !== null && key.length > prefix.length && key.length < 512;
}

function readComposerDrafts(): ComposerDrafts {
  try {
    const raw = getLocalStorage()?.getItem(STORAGE_KEY);
    if (!raw || raw.length > MAX_STORED_CHARS * 2) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.drafts)) return {};
    const drafts: ComposerDrafts = {};
    for (const [key, value] of Object.entries(parsed.drafts)) {
      if (!validKey(key)) continue;
      const draft = cleanDraft(key, value);
      if (draft) drafts[key] = draft;
    }
    return drafts;
  } catch {
    return {};
  }
}

export function loadComposerDrafts(): ComposerDrafts {
  return readComposerDrafts();
}
