import { z } from 'zod';
import {
  DROID_PROFILES,
  MAX_LIBRARY_ATTACHMENTS,
  NATIVE_IMPORT_PROVIDERS,
  PR_WATCH_MODES,
  githubPrUrl,
} from '@droidex/protocol';
import { botCommandSchema, teammatesCommandSchema } from '@droidex/protocol/wire';
import { assertValidInteractionResponse } from './interactionResponses.js';
import { assertValidResponseFormat } from './appPrompt.js';
import { computerUseCommandSchema } from './computerUse/appLevels.js';
import { assertValidMentions } from './providers/catalog.js';
import { isSafeNativeSessionId, MAX_NATIVE_SESSION_LIST_LIMIT } from './nativeSessionImport.js';
import { providerKind } from './providers/providerKind.js';
import { chatsCommandSchema } from './sidebar/chatOrganization.js';
import { needsYouSettleSchema } from './sidebar/needsYou.js';
import { suggestionsCommandSchema } from './suggestions/suggestionsCommandSchema.js';

export async function assertValidBridgeCommand(command: unknown): Promise<void> {
  if (typeof command !== 'object' || command === null) throw new Error('Invalid bridge command.');
  if ('responseFormat' in command) assertValidResponseFormat(command.responseFormat);
  if ('mentions' in command) assertValidMentions(command);
  if ('type' in command && command.type === 'pr_watch.set')
    z.object({
      type: z.literal('pr_watch.set'),
      appSessionId: z.string().min(1),
      mode: z.enum(PR_WATCH_MODES),
      prUrl: z.string().regex(githubPrUrl).optional(),
      prNumber: z.number().int().positive().safe().optional(),
      resetCap: z.boolean().optional(),
      maxWakes: z.number().int().min(1).max(10).optional(),
    })
      .strict()
      .parse(command);
  if ('type' in command && (command.type === 'chats.organize' || command.type === 'chats.import'))
    chatsCommandSchema.parse(command);
  if ('type' in command && String(command.type).startsWith('computerUse.'))
    computerUseCommandSchema.parse(command);
  if ('type' in command && command.type === 'simulator.folders.remove')
    z.object({ type: z.string(), folder: z.string().min(1) })
      .strict()
      .parse(command);
  if ('type' in command && command.type === 'needsYou.settle') needsYouSettleSchema.parse(command);
  if ('type' in command && String(command.type).startsWith('suggestions.'))
    suggestionsCommandSchema.parse(command);
  if ('type' in command && String(command.type).startsWith('teammates.'))
    teammatesCommandSchema.parse(command);
  assertValidBotCommand(command);
  // Only the Bot opens its Home segments.
  if (
    'type' in command &&
    command.type === 'session.create' &&
    'sessionPurpose' in command &&
    command.sessionPurpose === 'bot'
  )
    throw new Error('Bot sessions are opened by the Bot, not by session.create.');
  if (
    'type' in command &&
    command.type === 'session.create' &&
    'teammateId' in command &&
    command.teammateId !== undefined
  ) {
    if (typeof command.teammateId !== 'string' || !command.teammateId.trim())
      throw new Error('session.create teammateId must be a non-empty string.');
    if (
      ('cwd' in command &&
        command.cwd !== undefined &&
        (typeof command.cwd !== 'string' || command.cwd.trim() !== '')) ||
      ('canvas' in command && command.canvas !== undefined)
    )
      throw new Error("A teammate's own conversation cannot have a folder or canvas.");
  }
  assertValidSteerId(command);
  assertValidInteractionResponse(command);
  assertValidChatPreferences(command);
  if ('canvas' in command || 'canvasContext' in command) {
    const { assertCanvasTurnContext, parseSessionCanvasIntent } =
      await import('./canvas/canvasBridgeValidation.js');
    if ('canvas' in command) command.canvas = parseSessionCanvasIntent(command);
    if ('canvasContext' in command) assertCanvasTurnContext(command.canvasContext);
  }
  assertValidUsageRefresh(command);
  assertValidChildHistoryWatch(command);
  assertValidWorktreeCleanup(command);
  assertValidProcessStop(command);
  assertValidSearchCommand(command);
  assertValidFindCommand(command);
  assertValidNativeImportCommand(command);
  assertValidLibraryAttachments(command);
}

function assertValidBotCommand(command: object): void {
  if (!('type' in command) || typeof command.type !== 'string') return;
  if (!command.type.startsWith('bot.')) return;
  const { error } = botCommandSchema.safeParse(command);
  if (!error) return;
  const fields = error.issues.map(({ path }) => path.join('.')).filter(Boolean);
  throw new Error(
    `Invalid ${command.type} command${fields.length > 0 ? `: check ${fields.join(', ')}` : ''}.`,
  );
}

// Optional on a send; queue actions name the steer they are for.
function assertValidSteerId(command: object): void {
  const withdrawing = 'type' in command && command.type === 'session.withdrawSteer';
  const required = withdrawing || ('type' in command && command.type === 'session.sendNow');
  if (!required && !('steerId' in command)) return;
  const steerId = 'steerId' in command ? command.steerId : undefined;
  if (typeof steerId !== 'string' || !steerId) throw new Error('Invalid steer id.');
  if (withdrawing) {
    if (
      !('appSessionId' in command) ||
      typeof command.appSessionId !== 'string' ||
      !command.appSessionId
    )
      throw new Error('Invalid app session id.');
    if (!('requestId' in command) || typeof command.requestId !== 'string' || !command.requestId)
      throw new Error('Invalid withdrawal request id.');
  }
}

function assertValidChatPreferences(command: object): void {
  const settingsCommand =
    'type' in command &&
    (command.type === 'session.create' || command.type === 'session.updateSettings');
  if ('droidProfile' in command) {
    const profile = command.droidProfile;
    const allowsProfile =
      'type' in command &&
      (command.type === 'session.create' || command.type === 'sessions.importNative');
    if (
      !allowsProfile ||
      (profile !== undefined && !DROID_PROFILES.some((known) => known === profile))
    )
      throw new Error('A Droid profile can only be selected when creating or importing a session.');
  }
  if ('fastMode' in command) {
    if (typeof command.fastMode !== 'boolean') throw new Error('fastMode must be a boolean.');
    if (!settingsCommand) throw new Error('Fast mode only applies to top-level session settings.');
  }
  if ('ultracode' in command) {
    if (typeof command.ultracode !== 'boolean') throw new Error('ultracode must be a boolean.');
    if (!settingsCommand && !('type' in command && command.type === 'session.fork'))
      throw new Error('Ultracode only applies to top-level session settings.');
  }
  if ('contextWindowTokens' in command) {
    if (command.contextWindowTokens !== 200000 && command.contextWindowTokens !== 1000000)
      throw new Error('contextWindowTokens must be 200000 or 1000000.');
    if (!settingsCommand)
      throw new Error('A context window only applies to top-level session settings.');
  }
}

// Account reads can start a harness process, so their switches are validated here.
function assertValidUsageRefresh(command: object): void {
  if (!('type' in command) || command.type !== 'usage.refresh') return;
  const { provider, panelOpen, immediate } = command as Record<string, unknown>;
  if (!providerKind(provider)) throw new Error('usage.refresh needs a known harness.');
  if (typeof panelOpen !== 'boolean' || typeof immediate !== 'boolean')
    throw new Error('usage.refresh needs panelOpen and immediate as booleans.');
}

function assertValidChildHistoryWatch(command: object): void {
  if (!('type' in command) || command.type !== 'child.watchHistory') return;
  assertValidRequestId(
    'requestId' in command ? command.requestId : undefined,
    'child.watchHistory',
  );
  const target = 'target' in command ? command.target : undefined;
  assertValidChildHistoryTarget(target);
}

function assertValidChildHistoryTarget(target: unknown): void {
  if (target === null) return;
  if (typeof target !== 'object')
    throw new Error('child.watchHistory needs a child target or null.');
  const parentId = 'parentAppSessionId' in target ? target.parentAppSessionId : undefined;
  const childId = 'childSessionId' in target ? target.childSessionId : undefined;
  for (const id of [parentId, childId]) {
    if (typeof id !== 'string' || !id || id.length > 256)
      throw new Error('child.watchHistory needs stable parent and child IDs.');
  }
  const limit = 'limit' in target ? target.limit : undefined;
  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 1600)
  )
    throw new Error('child.watchHistory limit must be between 1 and 1600.');
}

function assertValidWorktreeCleanup(command: object): void {
  if (
    !('type' in command) ||
    typeof command.type !== 'string' ||
    !command.type.startsWith('sessions.worktreeRemoval.')
  )
    return;
  assertValidRequestId('requestId' in command ? command.requestId : undefined, 'Worktree cleanup');
  if (command.type !== 'sessions.worktreeRemoval.remove') return;
  if (
    !('fromCwd' in command) ||
    typeof command.fromCwd !== 'string' ||
    !('repositoryRoot' in command) ||
    typeof command.repositoryRoot !== 'string' ||
    !('budgetMs' in command) ||
    typeof command.budgetMs !== 'number' ||
    !Number.isFinite(command.budgetMs) ||
    command.budgetMs <= 0
  )
    throw new Error('Worktree cleanup needs checkout, repository, and a positive time budget.');
}

function assertValidProcessStop(command: object): void {
  if (!('type' in command) || command.type !== 'session.processes.stop') return;
  if (!('managedId' in command) || command.managedId === undefined) return;
  if (typeof command.managedId !== 'string' || !command.managedId) {
    throw new Error('Invalid managed process id.');
  }
}

function assertValidRequestId(requestId: unknown, commandName: string): void {
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128) {
    throw new Error(`${commandName} needs a request ID.`);
  }
}

function assertValidSearchCommand(command: object): void {
  if (!('type' in command) || command.type !== 'sessions.search') return;
  const cmd = command as Record<string, unknown>;
  assertValidRequestId(cmd.requestId, 'sessions.search');
  if (typeof cmd.query !== 'string') {
    throw new Error('sessions.search query must be a string.');
  }
  if (cmd.minTs === undefined) return;
  if (typeof cmd.minTs !== 'number' || !Number.isSafeInteger(cmd.minTs) || cmd.minTs < 0) {
    throw new Error('sessions.search minTs must be a non-negative integer timestamp.');
  }
}

function assertValidFindCommand(command: object): void {
  if (!('type' in command) || command.type !== 'session.find') return;
  const cmd = command as Record<string, unknown>;
  assertValidRequestId(cmd.requestId, 'session.find');
  if (!Array.isArray(cmd.appSessionIds) || !cmd.appSessionIds.every((id) => typeof id === 'string'))
    throw new Error('session.find appSessionIds must be a list of chat ids.');
}

function assertValidListNativeCommand(cmd: Record<string, unknown>): void {
  assertValidRequestId(cmd.requestId, 'sessions.listNative');
  if (
    cmd.provider !== undefined &&
    !NATIVE_IMPORT_PROVIDERS.some((known) => known === cmd.provider)
  ) {
    throw new Error('sessions.listNative received an unknown provider.');
  }
  if (cmd.cwd !== undefined && typeof cmd.cwd !== 'string') {
    throw new Error('sessions.listNative cwd must be a string.');
  }
  if (cmd.query !== undefined && typeof cmd.query !== 'string') {
    throw new Error('sessions.listNative query must be a string.');
  }
  if (cmd.limit === undefined) return;
  const validLimit =
    typeof cmd.limit === 'number' &&
    Number.isSafeInteger(cmd.limit) &&
    cmd.limit >= 1 &&
    cmd.limit <= MAX_NATIVE_SESSION_LIST_LIMIT;
  if (!validLimit) {
    throw new Error(
      `sessions.listNative limit must be between 1 and ${String(MAX_NATIVE_SESSION_LIST_LIMIT)}.`,
    );
  }
}

function assertValidImportNativeCommand(cmd: Record<string, unknown>): void {
  assertValidRequestId(cmd.requestId, 'sessions.importNative');
  if (!NATIVE_IMPORT_PROVIDERS.some((known) => known === cmd.provider)) {
    throw new Error('sessions.importNative needs a supported provider.');
  }
  if (!isSafeNativeSessionId(cmd.nativeSessionId)) {
    throw new Error('sessions.importNative needs a valid native session ID.');
  }
  if (cmd.droidProfile !== undefined) {
    if (cmd.provider !== 'droid') {
      throw new Error('droidProfile only applies when importing a Droid session.');
    }
    if (!DROID_PROFILES.some((known) => known === cmd.droidProfile)) {
      throw new Error('sessions.importNative received an unknown droidProfile.');
    }
  }
}

function assertValidNativeImportCommand(command: object): void {
  if (!('type' in command)) return;
  if (command.type === 'sessions.listNative') {
    assertValidListNativeCommand(command);
  } else if (command.type === 'sessions.importNative') {
    assertValidImportNativeCommand(command);
  }
}

const LIBRARY_ATTACHMENT_COMMANDS = new Set([
  'session.create',
  'session.send',
  'design.sendPrompt',
]);

function assertValidLibraryAttachments(command: object): void {
  if (!('libraryAttachments' in command) || command.libraryAttachments === undefined) return;
  const type = 'type' in command && typeof command.type === 'string' ? command.type : '';
  if (!LIBRARY_ATTACHMENT_COMMANDS.has(type)) {
    throw new Error('libraryAttachments is only valid on prompt-sending commands.');
  }
  const raw = command.libraryAttachments;
  if (!Array.isArray(raw) || raw.length > MAX_LIBRARY_ATTACHMENTS) {
    throw new Error(
      `libraryAttachments must be an array of at most ${String(MAX_LIBRARY_ATTACHMENTS)} attachments.`,
    );
  }
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      throw new Error('Each Library attachment must be an object.');
    }
    const ref = item as Record<string, unknown>;
    if (
      typeof ref.artifactId !== 'string' ||
      !ref.artifactId.trim() ||
      ref.artifactId.length > 256
    ) {
      throw new Error('Each Library attachment needs a valid artifactId.');
    }
    if (
      ref.version !== undefined &&
      (typeof ref.version !== 'number' || !Number.isSafeInteger(ref.version) || ref.version < 1)
    ) {
      throw new Error('Library attachment version must be a positive integer.');
    }
  }
}
