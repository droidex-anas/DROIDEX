import type { TestContext } from 'node:test';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { ProjectWakeQueue } from '../projects/ProjectWakeQueue.js';
import type { ChatLaunch, ProjectPort } from '../projects/sessions.js';
import type { Project, ThreadMessage } from '../projects/wakeLedger.js';

export const input: ChatLaunch = {
  title: 'Build',
  prompt: 'Build the feature.',
  provider: 'droid',
  autonomy: 'low',
  cwd: '/workspace',
};

export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function drain() {
  for (let i = 0; i < 8; i += 1) await tick();
}

export function deferred<T = void>() {
  let resolve: (value: T | PromiseLike<T>) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function wakeMessage(id: string, target = 'main'): ThreadMessage {
  return { id, from: 'worker', to: target, kind: 'result', text: id };
}

export function wakeProject(id = 'project'): Project {
  return {
    id,
    paused: false,
    todos: [],
    threads: [
      { appSessionId: 'main', title: 'Main' },
      { appSessionId: 'worker', ownerAppSessionId: 'main', title: 'Worker' },
    ],
    pending: [wakeMessage('first')],
  };
}

/** A started wake queue over `deliver`, closed and flushed when the test ends. */
export function wakeQueue(
  t: TestContext,
  deliver: (target: string, prompt: string) => Promise<AutomationDeliveryReceipt>,
  options: {
    save?: () => Promise<void>;
    fail?: (error: unknown) => void;
    sessions?: Partial<Pick<ProjectPort, 'get' | 'isLive' | 'steer'>>;
    launch?: (project: Project, thread: Project['threads'][number]) => Promise<boolean>;
  } = {},
): ProjectWakeQueue {
  const queue = new ProjectWakeQueue(
    {
      deliver,
      steer: async (target, prompt, _isCurrent, _now, delivery) => {
        const receipt = await deliver(target, prompt);
        if (receipt.status !== 'accepted') return false;
        delivery?.accepted();
        delivery?.acknowledged?.();
        return true;
      },
      awaitingApproval: () => false,
      pendingApproval: () => undefined,
      get: () => undefined,
      isLive: () => true,
      ...options.sessions,
    },
    options.save ?? (() => Promise.resolve()),
    (_project, error) => {
      if (!options.fail) throw error;
      options.fail(error);
    },
    () => undefined,
    () => () => false,
    options.launch,
  );
  queue.start([]);
  t.after(async () => {
    queue.close();
    await queue.flush();
  });
  return queue;
}

export function queuedThread(appSessionId: string, order: number): Project['threads'][number] {
  return {
    appSessionId,
    ownerAppSessionId: 'main',
    title: appSessionId,
    queuedSpawn: { phase: 'queued', input, order },
  };
}
