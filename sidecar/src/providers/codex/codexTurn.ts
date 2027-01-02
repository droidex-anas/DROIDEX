import { isAbsolute } from 'node:path';

import type { NormalizedEvent } from '../../normalize.js';
import type { Autonomy, ProviderMention } from '@droidex/protocol';

import type { ProviderModelSettings, SteerOutcome } from '../session.js';
import {
  buildCodexImageInputs,
  promptWithTurnAttachments,
  type TurnAttachment,
} from '../turnAttachments.js';
import {
  codexAutonomy,
  codexReviewer,
  codexSandboxPolicy,
  type LaunchRole,
} from './codexApprovals.js';

export interface TurnSettings {
  autonomy: Autonomy;
  autoFix?: boolean;
  role?: LaunchRole;
  model: ProviderModelSettings;
  // The model the thread resolved to, which is what a cleared model goes back
  // to: a turn's overrides stick to the thread, so omitting the field would
  // leave the last override in place instead.
  threadModel?: string;
  editableGuidance?: string;
}

// What a turn is asked for: the prompt plus the settings the session holds.
export function turnStartParams(
  threadId: string,
  prompt: string,
  mentions: ProviderMention[] | undefined,
  settings: TurnSettings,
  attachments?: readonly TurnAttachment[],
) {
  const { approvalPolicy, sandbox } = codexAutonomy(
    settings.autonomy,
    settings.role,
    settings.autoFix,
  );
  const model = settings.model.modelId ?? settings.threadModel;
  return {
    threadId,
    serviceTier: settings.model.fastMode ? 'priority' : 'default',
    input: turnInput(prompt, mentions, attachments),
    approvalPolicy,
    ...codexReviewer(settings.role),
    sandboxPolicy: codexSandboxPolicy(sandbox, settings.role),
    ...(model ? { model } : {}),
    ...(settings.model.reasoningEffort ? { effort: settings.model.reasoningEffort } : {}),
    // Codex reports no reasoning at all until a turn asks for a summary: the
    // reasoning item arrives empty and no delta ever follows. Without this the
    // whole thinking phase is blank in the transcript, whatever the effort.
    summary: 'auto',
    // A resumed thread keeps the instructions it started with. Codex adds this
    // to it, and only when it differs from what the thread was last given.
    ...(settings.editableGuidance
      ? {
          additionalContext: {
            droidex_guidance: { value: settings.editableGuidance, kind: 'application' as const },
          },
        }
      : {}),
  };
}

export function turnInput(
  prompt: string,
  mentions: ProviderMention[] = [],
  attachments?: readonly TurnAttachment[],
) {
  const { inputs: localImages } = buildCodexImageInputs(attachments);
  return [
    { type: 'text' as const, text: promptWithTurnAttachments(prompt, attachments) },
    ...localImages,
    ...mentions.map((mention) => {
      const path = mention.path;
      if (!path) throw new Error(`${mention.kind} mention ${mention.name} has no invocation path.`);
      if (mention.kind === 'skill') {
        if (!isAbsolute(path))
          throw new Error(`Skill mention ${mention.name} does not have an absolute skill path.`);
        return { type: 'skill' as const, name: mention.name, path };
      }
      const prefix = `${mention.kind}://`;
      if (!path.startsWith(prefix) || path.length === prefix.length)
        throw new Error(`${mention.kind} mention ${mention.name} has an invalid invocation path.`);
      return { type: 'mention' as const, name: mention.name, path };
    }),
  ];
}

// The two TUI slash commands backed by a real app-server operation. Codex
// does not resolve slash text in a prompt, so the session routes the exact
// invocation to the operation instead; anything else stays model input.
export type HarnessCommand = { kind: 'compact' } | { kind: 'review'; instructions?: string };

export function harnessCommand(prompt: string): HarnessCommand | undefined {
  const text = prompt.trim();
  if (text === '/compact') return { kind: 'compact' };
  if (text === '/review') return { kind: 'review' };
  if (text.startsWith('/review ')) return { kind: 'review', instructions: text.slice(8).trim() };
  return undefined;
}

// Bare `/review` takes the target the TUI's popup leads with; inline words are
// custom instructions, exactly as the TUI dispatches them.
export function reviewStartParams(threadId: string, instructions?: string) {
  return {
    threadId,
    target: instructions
      ? { type: 'custom' as const, instructions }
      : { type: 'uncommittedChanges' as const },
  };
}

// One turn's output and delivery acknowledgements, filled by notification
// handlers and drained by the streaming turn. Events outside a turn have no
// transcript to land in and are dropped.
export class TurnStream {
  private readonly queued: (NormalizedEvent | ((delivered: SteerOutcome) => void))[] = [];
  private waiting?: () => void;
  private settlement?: Error | 'done';

  // Items pushed after finish()/fail() are still drained before settlement returns or throws.
  push(events: (NormalizedEvent | ((delivered: SteerOutcome) => void))[]): void {
    this.queued.push(...events);
    this.wake();
  }

  finish(): void {
    this.settlement ??= 'done';
    this.wake();
  }

  // Echoes reached Codex, but a departing consumer cannot acknowledge them.
  discard(): void {
    for (const entry of this.queued) {
      if (typeof entry === 'function') entry('unconfirmed');
    }
    this.queued.length = 0;
    this.finish();
  }

  fail(error: Error): void {
    this.settlement ??= error;
    this.wake();
  }

  async *drain(): AsyncGenerator<NormalizedEvent, void, undefined> {
    for (;;) {
      const next = this.queued.shift();
      if (next) {
        if (typeof next === 'function') next(true);
        else yield next;
        continue;
      }
      if (this.settlement === 'done') return;
      if (this.settlement) throw this.settlement;
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.();
  }
}
