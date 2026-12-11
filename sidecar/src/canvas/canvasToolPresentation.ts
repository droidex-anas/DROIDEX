import type { CanvasActivity, KitReference, TranscriptEvent } from '@droidex/protocol';
import {
  CANVAS_MCP_SERVER_NAME,
  CANVAS_TOOL_NAMES,
  type CanvasToolName,
} from './canvasMcpNames.js';

import { objectValue } from '../values.js';

const THEME_OPERATIONS = ['read', 'save', 'apply', 'check'] as const;
type ThemeOperation = (typeof THEME_OPERATIONS)[number];
const IMAGE_KINDS = ['render', 'import'] as const;
type ImageKind = (typeof IMAGE_KINDS)[number];

export interface ToolProvenance {
  serverName: string;
  toolName: string;
  toolUseId: string;
}

export interface CanvasToolBinding {
  occurrenceId: string;
  toolUseId: string;
  sourceSessionId: string;
  action: CanvasActivity['action'];
  designIds: string[];
  revisionId?: string;
  frameNames?: string[];
  canvasId?: string;
  firstArtifact?: true;
  /** What a theme call was asked to do, which its messages name. */
  themeOperation?: ThemeOperation;
  /** What an image call was asked to do, which its messages name. */
  imageKind?: ImageKind;
  designSystem?: KitReference;
}

type ResultReferences = Pick<
  CanvasToolBinding,
  'designIds' | 'revisionId' | 'frameNames' | 'canvasId' | 'firstArtifact' | 'designSystem'
>;

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * Tools the server offered before it split them into single-purpose ones.
 * Stored transcripts still name them, so a replay or an export presents them
 * as it did: canvas_image's kind and canvas_theme's operation are arguments.
 */
const RETIRED_TOOL_NAMES = ['canvas_inspect', 'canvas_image', 'canvas_theme'] as const;
type PresentedToolName = CanvasToolName | (typeof RETIRED_TOOL_NAMES)[number];
const PRESENTED_TOOL_NAMES: readonly PresentedToolName[] = [
  ...CANVAS_TOOL_NAMES,
  ...RETIRED_TOOL_NAMES,
];
const ACTIONS: Record<PresentedToolName, CanvasActivity['action']> = {
  canvas_read: 'inspect',
  canvas_source: 'inspect',
  canvas_view: 'inspect',
  canvas_create: 'create',
  canvas_write: 'write',
  canvas_edit: 'write',
  canvas_arrange: 'arrange',
  canvas_remove: 'remove',
  canvas_annotate: 'annotate',
  canvas_export: 'image',
  canvas_import_image: 'image',
  design_system_read: 'theme',
  design_system_save: 'theme',
  design_system_apply: 'theme',
  design_system_check: 'theme',
  canvas_inspect: 'inspect',
  canvas_image: 'image',
  canvas_theme: 'theme',
};
/** What a design system or image call was asked to do, which its messages name. */
const THEME_OPERATION: Partial<Record<PresentedToolName, ThemeOperation>> = {
  design_system_read: 'read',
  design_system_save: 'save',
  design_system_apply: 'apply',
  design_system_check: 'check',
};
const IMAGE_KIND: Partial<Record<PresentedToolName, ImageKind>> = {
  canvas_export: 'render',
  canvas_import_image: 'import',
};
const VERBS = {
  create: ['Creating designs', 'Created designs', 'Could not create designs'],
  write: ['Updating design', 'Updated design', 'Could not update design'],
  inspect: ['Inspecting canvas', 'Inspected canvas', 'Could not inspect canvas'],
  arrange: ['Arranging designs', 'Arranged designs', 'Could not arrange designs'],
  remove: ['Removing designs', 'Removed designs', 'Could not remove designs'],
  annotate: ['Annotating canvas', 'Annotated canvas', 'Could not annotate canvas'],
  theme: ['Reading design system', 'Read design system', 'Could not read design system'],
  image: ['Rendering image', 'Rendered image', 'Could not render image'],
} as const;
const THEME_VERBS: Record<ThemeOperation, readonly [string, string, string]> = {
  read: VERBS.theme,
  save: ['Saving design system', 'Saved design system', 'Could not save design system'],
  apply: ['Applying design system', 'Applied design system', 'Could not apply design system'],
  check: ['Checking design system', 'Checked design system', 'Could not check design system'],
};
const IMAGE_VERBS: Record<ImageKind, readonly [string, string, string]> = {
  render: VERBS.image,
  import: ['Importing image', 'Imported image', 'Could not import image'],
};

function canvasToolName(name: string | undefined): PresentedToolName | undefined {
  if (!name) return undefined;
  let prefix = `mcp__${CANVAS_MCP_SERVER_NAME}__`;
  if (!name.startsWith(prefix)) prefix = `${CANVAS_MCP_SERVER_NAME}___`;
  if (!name.startsWith(prefix)) return undefined;
  const toolName = name.slice(prefix.length);
  return PRESENTED_TOOL_NAMES.find((candidate) => candidate === toolName);
}

export function canvasToolProvenance(
  name: string | undefined,
  toolUseId: string | undefined,
): ToolProvenance | undefined {
  const toolName = canvasToolName(name);
  return toolName && toolUseId
    ? { serverName: CANVAS_MCP_SERVER_NAME, toolName, toolUseId }
    : undefined;
}

export function safeFrameName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  if (!name || name.length > 120) return undefined;
  for (const character of name) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return undefined;
  }
  return name;
}

function designIds(value: unknown): string[] {
  const input = objectValue(value);
  if (!input) return [];
  const ids = new Set<string>();
  const add = (candidate: unknown) => {
    if (isIdentifier(candidate)) ids.add(candidate);
  };
  add(input.designId);
  const frames = Array.isArray(input.frames) ? input.frames : [];
  for (const frame of frames.slice(0, 50)) add(objectValue(frame)?.designId);
  const named = Array.isArray(input.designIds) ? input.designIds : [];
  for (const designId of named.slice(0, 50)) add(designId);
  return [...ids];
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

export function kitReference(value: unknown): KitReference | undefined {
  const kit = objectValue(value);
  if (!kit) return undefined;
  const { id, version, status } = kit;
  if (status !== 'saved' && status !== 'proposed' && status !== 'applied') return undefined;
  if (!isIdentifier(id) || typeof version !== 'number' || !Number.isSafeInteger(version))
    return undefined;
  return version < 1 ? undefined : { id, version, status };
}

// A save answers with the kit it saved or the base it proposed on; apply with the kit it applied.
function kitIn(record: Record<string, unknown> | undefined): KitReference | undefined {
  if (record?.status === 'proposed')
    return kitReference({ id: record.id, version: record.baseVersion, status: 'proposed' });
  if (record?.status === 'saved' || record?.status === 'applied')
    return kitReference({ ...objectValue(record.ref), status: record.status });
  return undefined;
}

export function themeOperation(value: unknown): ThemeOperation | undefined {
  return THEME_OPERATIONS.find((operation) => operation === value);
}

export function imageKind(value: unknown): ImageKind | undefined {
  return IMAGE_KINDS.find((kind) => kind === value);
}

function resultReferences(text: string | undefined): ResultReferences {
  if (!text || text.length > 256_000) return { designIds: [] };
  try {
    return referencesIn(objectValue(JSON.parse(text)));
  } catch {
    return { designIds: [] };
  }
}

function referencesIn(record: Record<string, unknown> | undefined): ResultReferences {
  // A create answers under `created` and a write under `receipt`; reads answer at the top.
  const answer = objectValue(record?.created) ?? objectValue(record?.receipt) ?? record;
  const revisionId = answer?.revisionId;
  const canvasId = answer?.canvasId ?? record?.canvasId;
  const frameNames = safeFrameNames(answer?.frames);
  const designSystem = kitIn(record);
  return {
    designIds: designIds(answer),
    ...(isIdentifier(revisionId) ? { revisionId } : {}),
    ...(isIdentifier(canvasId) ? { canvasId } : {}),
    ...(frameNames.length ? { frameNames } : {}),
    ...(record?.chatAttached === true ? { firstArtifact: true } : {}),
    ...(designSystem ? { designSystem } : {}),
  };
}

function safeFrameNames(value: unknown): string[] {
  const frames = Array.isArray(value) ? value : [];
  return frames.slice(0, 50).flatMap((frame) => {
    const name = safeFrameName(objectValue(frame)?.name);
    return name ? [name] : [];
  });
}

/** The binding with what its result named, or the same binding when it named nothing new. */
function withResult(binding: CanvasToolBinding, result: ResultReferences): CanvasToolBinding {
  const { designIds: ids, ...named } = result;
  const changed =
    ids.some((id) => !binding.designIds.includes(id)) ||
    (named.revisionId !== undefined && named.revisionId !== binding.revisionId) ||
    (named.frameNames !== undefined && named.frameNames.join() !== binding.frameNames?.join()) ||
    (named.canvasId !== undefined && named.canvasId !== binding.canvasId) ||
    (named.firstArtifact === true && binding.firstArtifact !== true) ||
    (named.designSystem !== undefined &&
      !sameKitReference(named.designSystem, binding.designSystem));
  if (!changed) return binding;
  return { ...binding, ...named, designIds: [...new Set([...binding.designIds, ...ids])] };
}

function sameKitReference(a: KitReference, b: KitReference | undefined): boolean {
  return a.id === b?.id && a.version === b.version && a.status === b.status;
}

function bindingSource(event: TranscriptEvent): string {
  return event.role === 'primary' ? 'primary' : event.sourceSessionId;
}

function bindingKey(sourceSessionId: string, toolUseId: string, occurrenceId: string): string {
  return `${sourceSessionId}\0${toolUseId}\0${occurrenceId}`;
}

function bindingFrom(
  provenance: ToolProvenance,
  event: TranscriptEvent,
): CanvasToolBinding | undefined {
  if (provenance.serverName !== CANVAS_MCP_SERVER_NAME || !provenance.toolUseId) return undefined;
  const toolName = PRESENTED_TOOL_NAMES.find((name) => name === provenance.toolName);
  if (!toolName) return undefined;
  const args = objectValue(event.toolArgs);
  const operation =
    toolName === 'canvas_theme' ? themeOperation(args?.operation) : THEME_OPERATION[toolName];
  const kind = toolName === 'canvas_image' ? imageKind(args?.kind) : IMAGE_KIND[toolName];
  return {
    occurrenceId: event.id,
    toolUseId: provenance.toolUseId,
    sourceSessionId: bindingSource(event),
    action: ACTIONS[toolName],
    designIds: designIds(event.toolArgs),
    ...(operation ? { themeOperation: operation } : {}),
    ...(kind ? { imageKind: kind } : {}),
  };
}

function verbsOf(binding: CanvasToolBinding): readonly [string, string, string] {
  if (binding.themeOperation) return THEME_VERBS[binding.themeOperation];
  if (binding.imageKind) return IMAGE_VERBS[binding.imageKind];
  return VERBS[binding.action];
}

function activity(binding: CanvasToolBinding, event: TranscriptEvent): CanvasActivity {
  let state: CanvasActivity['state'] = 'completed';
  if (event.kind === 'tool_call') state = 'running';
  else if (event.kind === 'error' || event.isError || event.interrupted) state = 'failed';
  const verb = verbsOf(binding);
  let message = completedMessage(binding, verb[1]);
  if (event.interrupted) message = 'Canvas tool stopped.';
  else if (state === 'running') message = verb[0];
  else if (state === 'failed') message = verb[2];
  const kit =
    state === 'completed' && binding.action === 'theme' ? binding.designSystem : undefined;
  return {
    toolUseId: binding.toolUseId,
    action: binding.action,
    designIds: binding.designIds,
    state,
    message,
    ...artifactNames(binding),
    ...(kit ? { designSystem: kit } : {}),
  };
}

function completedMessage(binding: CanvasToolBinding, done: string): string {
  if (binding.action === 'theme' && binding.designSystem) return kitMessage(binding.designSystem);
  if (binding.action === 'write' && binding.revisionId) return `${done} · ${binding.revisionId}`;
  if (binding.action === 'create' && binding.frameNames?.length === 1)
    return `Created ${binding.frameNames[0]}`;
  return done;
}

// Names the kit by id only: its name is the user's content and stays out of the transcript.
function kitMessage({ id, version, status }: KitReference): string {
  if (status === 'proposed') return `Proposed changes to design system ${id}`;
  return `${status === 'saved' ? 'Created' : 'Applied'} design system ${id} · v${String(version)}`;
}

/** What names the artifact a create or write made, for the transcript's card. */
function artifactNames(
  binding: CanvasToolBinding,
): Pick<CanvasActivity, 'canvasId' | 'title' | 'revisionId' | 'firstArtifact'> {
  return {
    ...(binding.canvasId ? { canvasId: binding.canvasId } : {}),
    ...(binding.frameNames?.length ? { title: binding.frameNames[0] } : {}),
    ...(binding.revisionId ? { revisionId: binding.revisionId } : {}),
    ...(binding.firstArtifact ? { firstArtifact: true } : {}),
  };
}

export class CanvasToolPresentation {
  private readonly bindings = new Map<string, CanvasToolBinding>();
  private readonly active = new Map<string, CanvasToolBinding>();
  private readonly settled = new Set<string>();

  constructor(
    bindings: Iterable<CanvasToolBinding> = [],
    private readonly remember?: (binding: CanvasToolBinding) => void,
  ) {
    const candidates = new Map<string, Map<string, CanvasToolBinding>>();
    for (const binding of bindings) {
      this.bindings.set(
        bindingKey(binding.sourceSessionId, binding.toolUseId, binding.occurrenceId),
        binding,
      );
      const key = `${binding.sourceSessionId}\0${binding.toolUseId}`;
      const occurrences = candidates.get(key) ?? new Map<string, CanvasToolBinding>();
      occurrences.set(binding.occurrenceId, binding);
      candidates.set(key, occurrences);
    }
    for (const [key, occurrences] of candidates) {
      if (occurrences.size === 1) {
        for (const binding of occurrences.values()) this.active.set(key, binding);
      }
    }
  }

  hasBinding(event: TranscriptEvent): boolean {
    return Boolean(
      event.toolUseId && this.active.has(`${bindingSource(event)}\0${event.toolUseId}`),
    );
  }

  clearBindings(sourceSessionId: string): void {
    for (const [key, binding] of this.active) {
      if (binding.sourceSessionId === sourceSessionId) this.active.delete(key);
    }
    for (const [key, binding] of this.bindings) {
      if (binding.sourceSessionId === sourceSessionId) {
        this.bindings.delete(key);
        this.settled.delete(key);
      }
    }
  }

  project(
    event: TranscriptEvent,
    provenance?: ToolProvenance,
    occurrenceId?: string,
  ): TranscriptEvent {
    if (event.kind !== 'tool_call' && event.kind !== 'tool_result' && event.kind !== 'error')
      return event;
    if (canvasToolName(event.toolName) && !event.toolUseId) {
      return {
        ...event,
        kind: 'error',
        toolName: undefined,
        toolArgs: undefined,
        text: 'Canvas tool event lacked a tool-use ID.',
        isError: true,
      };
    }
    provenance ??= canvasToolProvenance(event.toolName, event.toolUseId);
    const toolUseId = event.canvasActivity?.toolUseId ?? event.toolUseId;
    const source = bindingSource(event);
    const activeKey = toolUseId ? `${source}\0${toolUseId}` : undefined;
    if (event.toolName && !provenance && !event.canvasActivity) {
      if (activeKey) this.active.delete(activeKey);
      return event;
    }
    // A live-only snapshot binds nothing: the stored call is the occurrence a
    // replay looks its binding up by.
    if (event.transient && event.kind === 'tool_call' && provenance) {
      const started = bindingFrom(provenance, event);
      return started ? shownEvent(started, event) : event;
    }
    let binding = activeKey ? this.active.get(activeKey) : undefined;
    if (occurrenceId && toolUseId)
      binding = this.bindings.get(bindingKey(source, toolUseId, occurrenceId));
    if (
      event.kind === 'tool_call' &&
      binding &&
      this.settled.has(bindingKey(source, binding.toolUseId, binding.occurrenceId))
    )
      binding = undefined;
    if (event.canvasActivity && !binding)
      binding = {
        occurrenceId: occurrenceId ?? event.id,
        toolUseId: event.canvasActivity.toolUseId,
        sourceSessionId: bindingSource(event),
        action: event.canvasActivity.action,
        designIds: event.canvasActivity.designIds,
        ...(event.canvasActivity.designSystem
          ? { designSystem: event.canvasActivity.designSystem }
          : {}),
      };
    if (provenance && (event.kind === 'tool_call' || !binding)) {
      const next = bindingFrom(provenance, event);
      if (next) {
        next.occurrenceId = occurrenceId ?? binding?.occurrenceId ?? event.id;
        let selected = binding;
        if (selected?.action !== next.action) selected = next;
        else {
          selected = {
            ...selected,
            occurrenceId: next.occurrenceId,
            designIds: [...new Set([...selected.designIds, ...next.designIds])],
            ...(next.themeOperation ? { themeOperation: next.themeOperation } : {}),
            ...(next.imageKind ? { imageKind: next.imageKind } : {}),
          };
        }
        if (
          binding?.occurrenceId !== selected.occurrenceId ||
          binding.action !== selected.action ||
          binding.designIds.join() !== selected.designIds.join() ||
          binding.themeOperation !== selected.themeOperation ||
          binding.imageKind !== selected.imageKind
        ) {
          binding = selected;
          this.remember?.(binding);
          this.bindings.set(
            bindingKey(binding.sourceSessionId, binding.toolUseId, binding.occurrenceId),
            binding,
          );
        }
      }
    }
    if (!binding) return event;
    if (activeKey) this.active.set(activeKey, binding);
    if (event.kind === 'tool_result') {
      const named = withResult(binding, resultReferences(event.text));
      if (named !== binding) {
        binding = named;
        this.remember?.(binding);
        this.bindings.set(
          bindingKey(binding.sourceSessionId, binding.toolUseId, binding.occurrenceId),
          binding,
        );
        if (activeKey) this.active.set(activeKey, binding);
      }
    }
    if (event.kind !== 'tool_call')
      this.settled.add(bindingKey(source, binding.toolUseId, binding.occurrenceId));
    return shownEvent(binding, event);
  }
}

function shownEvent(binding: CanvasToolBinding, event: TranscriptEvent): TranscriptEvent {
  const shown = activity(binding, event);
  return {
    ...event,
    kind: event.kind === 'error' ? 'tool_result' : event.kind,
    toolName: `Canvas ${binding.action}`,
    toolArgs: undefined,
    text: event.kind !== 'tool_call' ? shown.message : undefined,
    canvasActivity: shown,
  };
}
