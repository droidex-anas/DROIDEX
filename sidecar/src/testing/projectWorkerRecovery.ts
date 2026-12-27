import assert from 'node:assert/strict';
import { createSdkMcpServer } from '@factory/droid-sdk/node';
import { droidexUserDataDir } from '../droidexPaths.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from '../liveRuntimeJournal.js';
import { portRangeEnv } from '../projects/portRanges.js';
import { ProviderTranscriptFile } from '../providers/ProviderTranscriptFile.js';
import { readFullTranscript } from './sessionTranscriptSupport.js';
import { currentToolsNote, launchGuidance, toolGuide } from '../toolGuide.js';
import { PROJECT_WORKER_GUIDE } from '../sessionGuidance.js';
import { RESTART_CONTINUE_PROMPT } from '../sessionAdoption.js';
import { createSessionManagerTestContext, historicalSummary } from './sessionManagerTestContext.js';
import { deferred } from './deferred.js';

export function projectWorkerRecovery() {
  const appSessionId = 'app-worker';
  let started = false;
  const recovered = deferred();
  const h = createSessionManagerTestContext({
    projectTools: {
      serve: ({ id }) =>
        Promise.resolve(
          id === appSessionId
            ? {
                caller: { role: 'worker', projectId: 'project', taskId: 'T1', workerId: 'W1' },
                server: createSdkMcpServer({ name: 'droidex-project', tools: [] }),
                retainWorkerPorts: () =>
                  Promise.resolve({
                    extraEnv: portRangeEnv({ start: 4100, end: 4109 }),
                    release: () => undefined,
                  }),
              }
            : undefined,
        ),
      mayContinue: () => Promise.resolve(true),
      refusedTurn: () => undefined,
      heardUser: () => undefined,
    },
    onEvent: (event) => {
      if (event.type !== 'session.updated' || event.session.appSessionId !== appSessionId) return;
      if (event.session.streaming) started = true;
      else if (started) recovered.resolve();
    },
  });
  // The manager pins a fresh profile when constructed. Keep that journal even
  // if a provider fixture switches its own data directory afterwards.
  const workerJournal = new LiveRuntimeJournal(liveRuntimeJournalPath(droidexUserDataDir()));
  return {
    close: () => h.dispose(),
    async verify(
      provider: 'opencode' | 'devin',
      providerSessionId: string,
      cwd: string,
      requests: () => Promise<readonly { method?: string; params?: { prompt?: unknown } }[]>,
    ) {
      const lastActiveAt = Date.now();
      const summary = {
        ...historicalSummary(appSessionId, providerSessionId),
        providerSessionId,
        phase: 'running' as const,
        streaming: true,
        updatedAt: lastActiveAt,
        cwd,
        provider,
        projectTools: 'worker-5' as const,
      };
      const transcript = new ProviderTranscriptFile(appSessionId, () => summary);
      await transcript.appendPrompt('Original assignment');
      await transcript.flush();
      h.fixture.seedHistorySummaries([summary]);
      workerJournal.write({
        sessions: [{ ...summary, lastActiveAt }],
        children: [],
        processes: [],
      });
      await h.whenSessionHistoryReady();
      assert.ok(h.manager.isSessionLive(appSessionId), 'startup did not reopen the worker');
      await recovered.promise;
      const forwarded = 'Forwarded from project chat (user message msg-1):\n\nKeep the examples.';
      await h.handle({ type: 'session.send', appSessionId, text: forwarded });

      // The role guide goes with every prompt and the tool guide with the first. Devin
      // names a chat after how its first prompt starts, so there it comes last.
      const audience = { annotations: { audience: ['assistant'] } };
      const tools = launchGuidance(
        toolGuide({
          ownedMcpServerNames: ['droidex-project', 'droidex-canvas'],
          projectRole: 'worker',
        }),
      );
      assert.ok(tools);
      const guides = (index: number) => {
        const first = index === 0 ? `${currentToolsNote(true)}\n\n${tools}` : undefined;
        return provider === 'devin'
          ? { before: PROJECT_WORKER_GUIDE, after: first }
          : { before: [PROJECT_WORKER_GUIDE, first].filter(Boolean).join('\n\n') };
      };
      assert.deepEqual(
        (await requests())
          .filter(({ method }) => method === 'session/prompt')
          .map(({ params }) => params?.prompt),
        [RESTART_CONTINUE_PROMPT, forwarded].map((text, index) => {
          const { before, after } = guides(index);
          return [
            { type: 'text', text: before, ...audience },
            { type: 'text', text },
            ...(after ? [{ type: 'text', text: after, ...audience }] : []),
          ];
        }),
      );
      const visible = await readFullTranscript(
        appSessionId,
        providerSessionId,
        transcript.path,
        'primary',
      );
      assert.deepEqual(
        visible.filter(({ author }) => author === 'user').map(({ text }) => text),
        ['Original assignment', forwarded],
      );
    },
  };
}
