// Stored-transcript line → TranscriptEvent translation.
//
// Each stored JSONL row converts to its events independently (no cross-line
// state), which is what makes the reader's backward, parse-on-demand
// windowing in sessionTranscript.ts safe. This module owns the line-to-event
// mapping, the canonical event builder, and the text shaping (trimming,
// system-text filtering, tool-result stringification) every parsed event
// shares.
import { toolResultParts } from './toolResultImages.js';
import { dateMs, numberValue, objectValue, stringValue } from './values.js';
import { designPromptDisplayFromText } from './browser/designPromptDisplay.js';
import { appPromptDisplayFromText, hasAppFence } from './appPrompt.js';
import { droidVisualsAsApps, unescapeVisualize } from './droidVisuals.js';
import { branchPromptDisplayFromText } from './branchPrompt.js';
import { promptWithoutTurnAttachments } from './providers/turnAttachments.js';
import { sideChatPromptDisplayFromText } from './sideChatPrompt.js';
import { wakeWithoutHandover } from './projects/projectMessages.js';
import { canvasPinsFromPrompt } from './canvas/canvasPinsPrompt.js';
import { sideChatRepliesFromPrompt } from './sideChatReplies.js';
import { promptWithoutWaitingReports } from './sidebar/reportBack.js';
import { parseSkillActivation } from './skillSignals.js';
import type { SessionRole, TranscriptEvent, CanvasActivity } from '@droidex/protocol';
import { answeredByOf } from './bot/answeredBy.js';
import { droidPrAutofixNotice, parseStoredNotice } from './sessionNotices.js';
import { CanvasToolPresentation, canvasToolProvenance } from './canvas/canvasToolPresentation.js';
import { readCanvasToolBindings } from './canvas/canvasToolBindings.js';

// Replayed text is capped so one enormous message cannot dominate a history
// page. An App answer is the exception: it is a document that only runs when
// its `app` fence survives whole, so it carries its own far larger bound. At
// the shared cap a real /visualize answer (25k-35k chars) replayed with the
// fence cut mid-script and rendered dead after a restart. Keyed native
// messages stay whole under the reader's page byte budget instead.
const MAX_TEXT_CHARS = 12_000;
const MAX_APP_ANSWER_CHARS = 256_000;

// Droid persists caller-supplied message ids; native writers use the same marker.
export const STEER_MESSAGE_PREFIX = 'droidex-steer-';

export function isLlmOnlyMessage(message: unknown): boolean {
  return objectValue(message)?.visibility === 'llm_only';
}

export interface StoredMessageLine {
  type?: string;
  id?: string;
  timestamp?: string;
  spoken?: boolean;
  message?: {
    role?: string;
    content?: unknown[];
    visibility?: unknown;
  };
  // Where the provider can fork the conversation after this message. Written by
  // DROIDEX's own transcript; a Droid file's message id is already that point.
  forkPointId?: string;
  // Written on a user prompt row before dispatch so delivery receipts reconcile by id.
  deliveryId?: string;
}

export interface StoredSessionStart {
  type?: string;
  id?: string;
  cwd?: string;
  title?: string;
  sessionTitle?: string;
  // Written only by DROIDEX's own writer for non-Droid providers; a Droid file
  // carries neither, which is what keeps every existing session reading as Droid.
  provider?: string;
  resumeId?: string;
  canvasTools?: string;
  projectTools?: string;
  // A Bot session's role and tools, and for a Bot child its starter. Home
  // names its purpose apart from its tools, so a Home that lost them is refused.
  sessionPurpose?: string;
  botTools?: string;
  startedBy?: unknown;
  // Droid only loads a session from the Factory organization it was created in.
  organizationId?: string;
  decompSessionType?: string;
  // Present when this session was spawned by another session's tool call
  // (Factory Task tool children). Such sessions are not standalone conversations.
  callingSessionId?: string;
  callingToolUseId?: string;
}

// The fixed context every event parsed from one stored line shares.
interface EventBase {
  appSessionId: string;
  sourceProviderSessionId: string;
  role: SessionRole;
  messageId: string;
  ts: number;
}

// The first defined, non-empty string (empty strings fall through).
function nonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) if (value) return value;
  return '';
}

function event(
  base: EventBase,
  index: number,
  kind: TranscriptEvent['kind'],
  extra: Partial<TranscriptEvent>,
): TranscriptEvent {
  return {
    id: extra.textUpdate
      ? `${base.sourceProviderSessionId}:message:${extra.textUpdate.messageId}:${kind}`
      : `${base.sourceProviderSessionId}:${base.messageId}:${String(index)}:${kind}`,
    appSessionId: base.appSessionId,
    sourceSessionId:
      base.role === 'primary' && base.sourceProviderSessionId !== 'user'
        ? 'primary'
        : base.sourceProviderSessionId,
    role: base.role,
    ts: base.ts,
    kind,
    ...extra,
  };
}

function assistantBlockEvent(
  base: EventBase,
  index: number,
  block: Record<string, unknown>,
  forkPointId: string | undefined,
  fullText: boolean,
): TranscriptEvent | null {
  const type = stringValue(block.type);
  if (type === 'text' || type === 'thinking') {
    const update = objectValue(block.textUpdate);
    if (block.textUpdate !== undefined) {
      const messageId = stringValue(update?.messageId);
      const kind = update?.kind;
      if (!messageId || (kind !== 'delta' && kind !== 'snapshot'))
        throw new Error('Invalid native message identity in saved transcript. Start a new chat.');
      if (
        typeof block.messageStartLine !== 'number' ||
        !Number.isSafeInteger(block.messageStartLine) ||
        block.messageStartLine < 1
      )
        throw new Error('Invalid native message anchor in saved transcript. Start a new chat.');
      const text =
        type === 'text'
          ? stringValue(block.text)
          : (stringValue(block.thinking) ?? stringValue(block.text));
      return text !== undefined && (text !== '' || kind === 'snapshot')
        ? event(base, index, type, {
            text,
            textUpdate: { messageId, kind },
            ...(forkPointId ? { forkPointId } : {}),
          })
        : null;
    }
  }
  // A progress update is a note the model wrote for the user. Droid streams it
  // live as assistant text, so it restores as text, not as a collapsed thought.
  const progressNote = type === 'thinking' && block.progressUpdate === true;
  if (type === 'thinking' && !progressNote) {
    const text = trimText(
      nonEmpty(stringValue(block.thinking), stringValue(block.text)),
      MAX_TEXT_CHARS,
    );
    return text ? event(base, index, 'thinking', { text }) : null;
  }
  if (type === 'text' || progressNote) {
    // Only Droid is taught the tag, so other harnesses' replies pass unchanged.
    const answer = droidVisualsAsApps(
      progressNote
        ? nonEmpty(stringValue(block.thinking), stringValue(block.text))
        : nonEmpty(stringValue(block.text)),
    );
    const text = fullText ? answer : trimAnswerText(answer);
    if (!text) return null;
    return event(base, index, 'text', { text, ...(forkPointId ? { forkPointId } : {}) });
  }
  if (type === 'tool_use') {
    const canvas = canvasActivityField(block);
    const occurrenceId = stringValue(block.canvasOccurrenceId);
    return event(base, index, 'tool_call', {
      toolName: nonEmpty(stringValue(block.name), 'tool'),
      toolArgs: block.input,
      // Carry the tool_use id so persisted child-session links resolve exactly
      // (duplicate-label spawns would otherwise fall back to label match).
      toolUseId: stringValue(block.id),
      pollsChildSessionId: stringValue(block.pollsChildSessionId),
      parentToolUseId: stringValue(objectValue(block.script_execution)?.outer_tool_use_id),
      ...(block.interrupted === true ? { interrupted: true } : {}),
      ...canvas,
      ...(canvas.canvasActivity && occurrenceId ? { id: occurrenceId } : {}),
    });
  }
  return null;
}

function nonAssistantBlockEvent(
  base: EventBase,
  index: number,
  block: Record<string, unknown>,
  messageRole: string | undefined,
  textOnly: boolean,
  fullText: boolean,
): TranscriptEvent | null {
  const type = stringValue(block.type);
  if (type === 'tool_result') {
    // A text-only read leaves the content, and the pictures it would save, unread.
    const parts = textOnly ? { text: '' } : toolResultParts(block.content);
    // The app's own transcript files keep the saved paths beside the text.
    const images = parts.images ?? storedImages(block.images);
    return event(base, index, 'tool_result', {
      toolName: stringValue(block.name),
      // Machine output, never a runnable App: the shared cap always applies.
      text: trimText(parts.text, MAX_TEXT_CHARS),
      ...(images ? { images } : {}),
      isError: Boolean(block.is_error ?? block.isError),
      // Carry the originating call's id so the renderer can correlate a
      // result to its tool_call exactly (result blocks have no name and
      // may not be adjacent to their call after replay/batching).
      toolUseId: stringValue(block.tool_use_id ?? block.toolUseId) ?? undefined,
      pollsChildSessionId: stringValue(block.pollsChildSessionId),
      ...(block.interrupted === true ? { interrupted: true } : {}),
      ...canvasActivityField(block),
    });
  }
  if (messageRole === 'user' && type === 'text') {
    const stored = unescapeVisualize(nonEmpty(stringValue(block.text)));
    const shown = userPromptDisplay(withoutSkillBody(stored), fullText);
    if ((!shown.text && !shown.sideChatReplies) || isSystemText(shown.text)) return null;
    const sourceProviderSessionId = base.role === 'primary' ? 'user' : base.sourceProviderSessionId;
    return event({ ...base, sourceProviderSessionId }, index, 'text', { ...shown, author: 'user' });
  }
  return null;
}

// Closes a pasted text, a quote or a Library file inside a prompt (built by the renderer's
// withPastedTexts and formatLibraryArtifactsForPrompt). The chat shows each one as
// a chip it finds by this tag, so a prompt carrying one stays whole: cut short, it
// would lose the tag and spill the whole block into the bubble.
const CARRIED_BLOCK_END =
  /^<\/(?:(?:pasted-content|quoted-text|reply-to-quote)(?:-\d+)?|library-artifact)>$/m;

/** The tag lines around a pasted text, a quote or its reply, which are not part of its words. */
export const CARRIED_TEXT_TAGS = /^<\/?(?:pasted-content|quoted-text|reply-to-quote)(?:-\d+)?>$/gm;

// A stored prompt as the chat shows it: plain text, never a runnable App, and
// without the attached files' paths, the canvas pins, the side-chat answers or
// the branch, design, app and side-chat framing it was sent with.
export function userPromptDisplay(storedText: string, fullText = false) {
  const outer = attachedToPrompt(
    promptWithoutWaitingReports(promptWithoutTurnAttachments(storedText)),
  );
  // A branch prompt carries a whole copied conversation after its request, and
  // a lead that takes over gets the Project's files ahead of its wake. Each is
  // cut to the part the user should see before the cap could cut that off.
  const words =
    branchPromptDisplayFromText(outer.text) ?? wakeWithoutHandover(outer.text) ?? outer.text;
  const rawText =
    fullText || CARRIED_BLOCK_END.test(words) ? words : trimText(words, MAX_TEXT_CHARS);
  // Design prompts once went out inside the App frame; both frames come off.
  const designDisplay = designPromptDisplayFromText(appPromptDisplayFromText(rawText) ?? rawText);
  // An App request wraps the whole composed prompt, frames and answers included.
  const inner = attachedToPrompt(
    designDisplay?.text ??
      appPromptDisplayFromText(rawText) ??
      sideChatPromptDisplayFromText(rawText) ??
      rawText,
  );
  return {
    text: inner.text,
    browserRefs: designDisplay?.browserRefs,
    sideChatReplies:
      outer.sideChatReplies ?? inner.sideChatReplies ?? designDisplay?.sideChatReplies,
    canvasFrames: outer.canvasFrames ?? inner.canvasFrames,
    canvasComponents: outer.canvasComponents ?? inner.canvasComponents,
  };
}

// The canvas pins and side-chat answers at the end of a composed prompt, split
// off the words they were sent with.
function attachedToPrompt(text: string) {
  const withPins = canvasPinsFromPrompt(text);
  const withReplies = sideChatRepliesFromPrompt(withPins?.text ?? text);
  return {
    text: withReplies?.text ?? withPins?.text ?? text,
    sideChatReplies: withReplies?.sideChatReplies,
    canvasFrames: withPins?.canvasFrames,
    canvasComponents: withPins?.canvasComponents,
  };
}

// Map one stored JSONL row to its transcript events. Each line converts
// independently (no cross-line state), which is what makes backward,
// parse-on-demand windowing safe. A text-only read, for search, still yields
// every event so their indices match the replay's.
export function parseSessionLineEvents(
  appSessionId: string,
  providerSessionId: string,
  role: SessionRole,
  line: StoredMessageLine | StoredSessionStart,
  {
    textOnly = false,
    fullText = false,
    canvas = new CanvasToolPresentation(readCanvasToolBindings(appSessionId)),
  }: { textOnly?: boolean; fullText?: boolean; canvas?: CanvasToolPresentation | null } = {},
): TranscriptEvent[] {
  const notice = parseStoredNotice(appSessionId, providerSessionId, role, line);
  if (notice) return [notice];
  // In-place daemon auto-compaction appends a compaction_state marker to the
  // SAME session file, so a mid-file record marks a summarize-away boundary
  // that must replay as a divider (a leading record replays the same way when
  // paging reaches the head of the segment).
  if (line.type === 'compaction_state') {
    const raw = line as Record<string, unknown>;
    const ts = dateMs(stringValue(raw.timestamp)) || 0;
    return [
      event(
        {
          appSessionId,
          sourceProviderSessionId: providerSessionId,
          role,
          messageId: nonEmpty(line.id, `compaction-${String(ts)}`),
          ts,
        },
        0,
        'compaction',
        { removedCount: numberValue(raw.removedCount) },
      ),
    ];
  }
  if (line.type !== 'message' || !('message' in line)) return [];
  const message = line.message;
  // Internal orchestration context is model-visible, not a user conversation turn.
  if (isLlmOnlyMessage(message)) return [];
  const content = Array.isArray(message?.content) ? message.content : [];
  const ts = dateMs(line.timestamp) || Date.now();
  const prNotice = droidPrAutofixNotice(appSessionId, providerSessionId, role, line, ts);
  if (prNotice) return [prNotice];
  if (line.spoken === true) {
    const spokenRole = message?.role;
    const text = stringValue(objectValue(content[0])?.text);
    if (!line.id || !text || (spokenRole !== 'user' && spokenRole !== 'assistant')) return [];
    return [
      {
        id: line.id,
        appSessionId,
        sourceSessionId: spokenRole === 'user' ? 'user' : 'primary',
        role: 'primary',
        ts,
        kind: 'text',
        text,
        ...(spokenRole === 'user' ? { author: 'user' } : {}),
        spoken: true,
      },
    ];
  }
  const base: EventBase = {
    appSessionId,
    sourceProviderSessionId: providerSessionId,
    role,
    messageId: nonEmpty(line.id, `${providerSessionId}-${String(ts)}`),
    ts,
  };
  const messageRole = message?.role;
  if (role !== 'primary' && messageRole === 'user' && message?.visibility === 'user_only') {
    return [];
  }

  const activation =
    role === 'primary' && messageRole === 'user' && message?.visibility === 'user_only'
      ? skillActivationFromContent(content)
      : undefined;
  if (activation) {
    const acknowledgement = event(base, 1, 'text', { text: activation.message });
    // Droid now stores the invocation as its own prompt row, so an activation
    // without a prompt is only the acknowledgement the live stream shows.
    if (!activation.prompt) return [acknowledgement];
    return [
      event({ ...base, sourceProviderSessionId: 'user', role: 'primary' }, 0, 'text', {
        ...userPromptDisplay(activation.prompt, fullText),
        author: 'user',
        skills: [activation.skillName],
      }),
      acknowledgement,
    ];
  }

  // Droid stores its own notices ("Unable to reach…", BYOK errors, budget
  // switches) as user text only the user sees. They are not the user's words.
  const droidNotice = messageRole === 'user' && message?.visibility === 'user_only';
  const forkPointId = line.forkPointId ?? line.id;
  const events: TranscriptEvent[] = [];
  content.forEach((item, index) => {
    const block = objectValue(item);
    if (!block) return;
    if (droidNotice && block.type === 'text') {
      const text = stringValue(block.text)?.trim();
      if (text) events.push(event(base, index, 'status', { text }));
      return;
    }
    const parsed =
      messageRole === 'assistant'
        ? assistantBlockEvent(base, index, block, forkPointId, fullText)
        : nonAssistantBlockEvent(base, index, block, messageRole, textOnly, fullText);
    if (parsed) {
      if (parsed.author === 'user' && line.id?.startsWith(STEER_MESSAGE_PREFIX))
        parsed.steered = true;
      if (parsed.author === 'user' && typeof line.deliveryId === 'string' && line.deliveryId)
        Object.assign(parsed, { deliveryId: line.deliveryId }, answeredByOf(line.deliveryId));
      events.push(parsed);
    }
  });
  if (!canvas) return events;
  return events.map((entry) =>
    canvas.project(
      entry,
      canvasToolProvenance(entry.toolName, entry.toolUseId),
      entry.kind === 'tool_call' ? entry.id : undefined,
    ),
  );
}

function canvasActivityField(block: Record<string, unknown>): { canvasActivity?: CanvasActivity } {
  const activity = objectValue(block.canvasActivity);
  const toolUseId = stringValue(block.id ?? block.tool_use_id ?? block.toolUseId);
  if (!activity || !toolUseId || activity.toolUseId !== toolUseId) return {};
  const action = (
    ['create', 'write', 'inspect', 'arrange', 'remove', 'annotate', 'theme', 'image'] as const
  ).find((value) => value === activity.action);
  const state = (['running', 'completed', 'failed'] as const).find(
    (value) => value === activity.state,
  );
  if (!action || !state || !Array.isArray(activity.designIds)) return {};
  const rawIds: unknown[] = activity.designIds;
  const designIds = rawIds.filter(
    (id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id),
  );
  if (designIds.length !== rawIds.length) return {};
  return { canvasActivity: { toolUseId, action, designIds, state, message: '' } };
}

function skillActivationFromContent(content: unknown[]) {
  if (content.length !== 1) return undefined;
  const block = objectValue(content[0]);
  if (stringValue(block?.type) !== 'text') return undefined;
  const text = stringValue(block?.text);
  if (!text) return undefined;
  return parseSkillActivation(text);
}

function storedImages(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const paths = value.filter((path): path is string => typeof path === 'string');
  return paths.length > 0 ? paths : undefined;
}

function trimText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[truncated ${String(text.length - max)} chars]`;
}

// Only an assistant answer becomes a runnable App, so only its text earns the
// larger bound. Thinking, user text, and tool output keep the shared cap.
function trimAnswerText(text: string): string {
  return trimText(text, hasAppFence(text) ? MAX_APP_ANSWER_CHARS : MAX_TEXT_CHARS);
}

// Droid expands a slash skill into the prompt row: the user's words, then the
// skill's body as a closing system notification that opens with this preamble.
// Any other mention of the tag is the user's own text.
const SKILL_BODY_START = '\n\n<system-notification>\nSkills provide specialized capabilities';

function withoutSkillBody(text: string): string {
  const start = text.indexOf(SKILL_BODY_START);
  if (start < 0 || !text.trimEnd().endsWith('</system-notification>')) return text;
  return text.slice(0, start).trimEnd();
}

function isSystemText(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith('<system-reminder>') || trimmed.startsWith('<system-notification>');
}
