import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { BotHomeSettings, BotSnapshot, ModelInfo } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { botToolSet } from './botMcpServer.js';
import { BotRuntime, type BotHomeHost } from './BotRuntime.js';
import { BotService, type BotHomeSettingsCommand, type BotQuotaReader } from './BotService.js';
import { noChatsOrProjects, withoutContext } from './watchesTestSupport.js';

export const model = (id: string, efforts: ModelInfo['supportedReasoningEfforts']): ModelInfo => ({
  id,
  displayName: id,
  isCustom: false,
  supportedReasoningEfforts: efforts,
  defaultReasoningEffort: 'medium',
});
export const models = {
  claude: [model('opus', ['medium', 'high']), model('haiku', ['low', 'medium'])],
  codex: [model('gpt-x', ['medium', 'xhigh'])],
};
export const OLD_HOME = 'home-old';
export const start: BotHomeSettings = {
  login: { provider: 'claude' },
  modelId: 'opus',
  reasoningEffort: 'high',
};
export const toCodex = { login: { provider: 'codex' } } as const;

// Store commits, turns and host calls are the progress these tests wait on.
const waiting: (() => void)[] = [];
export function progressed(): void {
  for (const resume of waiting.splice(0)) resume();
}
export async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise<void>((resume) => waiting.push(resume));
}
export function wasHeard(service: BotService): boolean {
  return service
    .readRecord()
    .conversation.some((message) => message.kind === 'user' && message.delivery === 'delivered');
}

function limits(usedPercent: number) {
  const row = (harness: string) =>
    ({
      harness,
      signed_in: true,
      windows: [{ used_pct: usedPercent, resets_at: null, pool: null, observedAt: Date.now() - 1 }],
    }) as unknown as HarnessLimitRow;
  return { read: () => Promise.resolve({ harnesses: [row('claude'), row('codex')] }) };
}

/** Moves mocked time on, once the step that just made progress has set its timer. */
export async function pass(t: TestContext, ms: number): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(ms);
}

/** Home on Claude Code unless `settings` say otherwise, with the sessions a host holds and the calls a test steers. */
export async function home(
  t: TestContext,
  options: {
    directory?: string;
    usedPercent?: number;
    unopened?: true;
    settings?: BotHomeSettings;
    limits?: BotQuotaReader;
    teammates?: BotHomeHost['teammates'];
    teammateLook?: BotHomeHost['teammateLook'];
  } = {},
) {
  const initial = options.settings ?? start;
  const directory = options.directory ?? (await mkdtemp(join(tmpdir(), 'droidex-home-switch-')));
  const wired: { runtime?: BotRuntime } = {};
  const commits: BotSnapshot['home'][] = [];
  const service = await BotService.open(
    directory,
    (batch) => {
      for (const event of batch.events) {
        if (event.kind === 'changed' && event.changes.home) commits.push(event.changes.home);
      }
      wired.runtime?.committed();
      progressed();
    },
    options.limits ?? limits(options.usedPercent ?? 5),
  );
  if (!options.directory && !options.unopened) {
    await service.startHomeSegment(
      { appSessionId: OLD_HOME, login: initial.login, botTools: botToolSet('home'), startedAt: 1 },
      initial,
    );
    await service.placeHome('/bot-home');
  }
  const sessions = new Set([OLD_HOME]);
  const live = new Set([OLD_HOME]);
  const turns: { segment: string; prompt: string; end: () => void }[] = [];
  const created: string[] = [];
  const calls = { stopped: [] as string[], interrupted: [] as string[], resumed: [] as string[] };
  const settings: unknown[] = [];
  const accept = (segment: string, prompt: string, isCurrent: () => boolean) => {
    if (!isCurrent()) return Promise.resolve<AutomationDeliveryReceipt>({ status: 'cancelled' });
    live.add(segment);
    const settled = new Promise<void>((resolve) => {
      turns.push({ segment, prompt: withoutContext(prompt), end: resolve });
    });
    progressed();
    return Promise.resolve<AutomationDeliveryReceipt>({ status: 'accepted', settled });
  };
  const host: BotHomeHost = {
    ...noChatsOrProjects,
    ...(options.teammates && { teammates: options.teammates }),
    ...(options.teammateLook && { teammateLook: options.teammateLook }),
    whenSessionsKnown: () => Promise.resolve(),
    catalog: () => Promise.resolve([]),
    homeRefusal: () => Promise.resolve(undefined),
    loginStatus: ({ provider }) =>
      Promise.resolve(
        provider === 'claude' || provider === 'codex'
          ? { readiness: 'ready', models: models[provider] }
          : undefined,
      ),
    homeFolder: () => Promise.resolve('/bot-home'),
    knownFolders: () => Promise.resolve([]),
    readAltLogin: () => Promise.resolve({ readiness: 'unauthenticated', models: [] }),
    reserve: () => () => undefined,
    exists: (id) => sessions.has(id),
    isResumable: (id) => sessions.has(id),
    isLive: (id) => live.has(id),
    isWorking: () => false,
    readLatest: () => Promise.resolve({}),
    readPage: () => Promise.resolve({ rows: [] }),
    create: (_command, id, launch) => {
      runtime.serve(id, 'home');
      sessions.add(id);
      live.add(id);
      created.push(id);
      progressed();
      const first = launch.firstTurn;
      first?.dispatched(accept(id, first.prompt() ?? '', first.isCurrent));
      return Promise.resolve(true);
    },
    resume: (id) => {
      calls.resumed.push(id);
      live.add(id);
      return Promise.resolve();
    },
    updateSettings: (_id, change) => {
      settings.push(change);
      return Promise.resolve(true);
    },
    setAutonomy: () => Promise.resolve(true),
    summary: () => undefined,
    stop: (id) => {
      calls.stopped.push(id);
      live.delete(id);
      progressed();
      return Promise.resolve();
    },
    interrupt: (id) => {
      calls.interrupted.push(id);
      turns.findLast(({ segment }) => segment === id)?.end();
      return Promise.resolve();
    },
    deliver: accept,
    steer: () => Promise.resolve('declined'),
    stopCount: () => 0,
    reconcile: () => Promise.resolve('not-delivered'),
  };
  const runtime = new BotRuntime(service, host);
  wired.runtime = runtime;
  t.after(async () => {
    runtime.stop();
    for (const { end } of turns) end();
    await runtime.settled();
    await service.idle();
    if (!options.directory) await rm(directory, { recursive: true, force: true });
  });
  if (!options.directory) await runtime.start();
  let requests = 0;
  const update = (changes: BotHomeSettingsCommand['changes'], interrupt = false) => {
    const { generation, settingsRevision } = service.readRecord().home;
    return runtime.updateHomeSettings({
      requestId: `change-${String((requests += 1))}`,
      expectedGeneration: generation,
      expectedRevision: settingsRevision,
      changes,
      interrupt,
    });
  };
  const settled = () =>
    until(() =>
      Object.values(service.readRecord().home.request?.fields ?? {}).every(
        ({ state }) => state !== 'pending',
      ),
    );
  return {
    directory,
    commits,
    service,
    runtime,
    host,
    sessions,
    live,
    turns,
    created,
    calls,
    settings,
    update,
    settled,
  };
}
