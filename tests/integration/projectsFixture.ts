import { expect, type Page } from '@playwright/test';
import type {
  ArtifactRecord,
  ClientCommand,
  ProjectView,
  ServerEvent,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import { session } from '../fixtures/automationFixtures';

export const PROJECT: ProjectView = {
  id: 'parser',
  name: 'Parser rewrite',
  goal: 'Rewrite the parser',
  cwd: '/repo',
  folder: '/projects/parser',
  lead: { provider: 'droid' },
  tasks: [
    {
      id: 'T1',
      title: 'Parser step 1',
      state: 'done',
      resolvedSummary: 'Nested blocks parse',
      workers: [
        {
          id: 'W1',
          title: 'Parser step 1',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'worker-1',
          state: 'done',
        },
      ],
    },
    {
      id: 'T2',
      title: 'Parser step 2',
      state: 'working',
      workers: [
        {
          id: 'W2',
          title: 'Parser step 2',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'worker-2',
          state: 'working',
          pullRequestUrl: 'https://github.com/o/r/pull/7',
        },
        {
          id: 'W3',
          title: 'Review parser changes',
          label: 'reviewer',
          harness: 'claude',
          appSessionId: 'worker-3',
          state: 'working',
          pullRequestUrl: 'https://github.com/o/r/pull/7',
        },
      ],
    },
  ],
  waiting: [],
  createdAt: 1,
  updatedAt: 1,
};

/** A document the Project saved, by the chat that saved it. */
export function savedDoc(id: string, title: string, appSessionId?: string): ArtifactRecord {
  return {
    id,
    kind: 'doc',
    title,
    mimeType: 'text/markdown',
    ext: '.md',
    sizeBytes: 1,
    authorKind: 'agent',
    appSessionId,
    projectId: PROJECT.id,
    tags: [],
    previewText: `${title} in full`,
    versionCount: 1,
    currentVersion: 1,
    pinned: false,
    archived: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

/* A bridge that answers the Project commands from an in-memory folder.
   Replies to the held command types wait until the test releases them. */
export async function openProject(
  page: Page,
  {
    project = PROJECT,
    lead,
    sessions = [],
    artifacts = [],
  }: {
    project?: ProjectView;
    lead?: { session: SessionSummary; transcript: TranscriptEvent[] };
    /** More chats the app knows, such as a done worker's. */
    sessions?: SessionSummary[];
    artifacts?: ArtifactRecord[];
  } = {},
) {
  const files = new Map([
    [
      'tasks/T1/workers/W1/HANDOFF.md',
      { content: 'The parser handles nested blocks.', version: 'h1' },
    ],
  ]);
  const messages: string[] = [];
  const leadSets: unknown[] = [];
  const answers: { waitingId: string; answer: string }[] = [];
  const responses: { requestId: string; outcome: string }[] = [];
  const holding = new Set<ClientCommand['type']>();
  const held: (() => void)[] = [];
  let emit: ((event: ServerEvent) => void) | undefined;
  let drop: (() => void) | undefined;
  // One sequence across connections, so a reconnected app takes what follows.
  let seq = 0;
  // As last published, so a delete takes away the Project it names.
  let projects: ProjectView[] = [];

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      drop = () => void socket.close();
      const send = (event: ServerEvent) => {
        if (event.type === 'projects.snapshot') projects = event.projects;
        seq++;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'projects-test',
            firstSeq: seq,
            lastSeq: seq,
            events: [{ seq, event }],
          }),
        );
      };
      emit = send;
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        const reply = (event: ServerEvent) => {
          if (holding.has(command.type)) held.push(() => send(event));
          else send(event);
        };
        switch (command.type) {
          case 'connect':
            send({ type: 'connection', status: 'connected' });
            return;
          case 'sessions.list':
            send({
              type: 'sessions.list',
              sessions: [
                {
                  ...session,
                  appSessionId: 'worker-3',
                  provider: 'claude',
                  projectTools: 'worker-3',
                  title: 'Review the parser',
                },
                ...(lead ? [lead.session] : []),
                ...sessions,
              ],
              earlierSessionsByCwd: {},
            });
            return;
          case 'projects.list':
            send({ type: 'projects.snapshot', projects: [project] });
            return;
          case 'project.plan.read':
            send({
              type: 'project.plan.result',
              requestId: command.requestId,
              ok: true,
              plan: {
                goal: PROJECT.goal,
                tasks: ['T1', 'T2', 'T3'].map((id, order) => ({
                  id,
                  title: `Parser step ${String(order + 1)}`,
                  owner: 'worker',
                  harness: 'droid',
                  order,
                  doneWhen: 'Tests pass',
                  assumptions: [],
                })),
              },
            });
            return;
          case 'project.file.read': {
            const file = files.get(command.path);
            // As the sidecar answers a file a worker has not written yet.
            if (!file) {
              reply({
                type: 'project.file.result',
                requestId: command.requestId,
                ok: false,
                error: `No ${command.path} in the test folder`,
              });
              return;
            }
            reply({
              type: 'project.file.result',
              requestId: command.requestId,
              ok: true,
              path: command.path,
              ...file,
            });
            return;
          }
          case 'session.loadHistory':
            if (lead && command.appSessionId === lead.session.appSessionId)
              send({
                type: 'session.history',
                appSessionId: command.appSessionId,
                progress: [],
                transcripts: lead.transcript,
              });
            return;
          case 'library.snapshot':
            send({
              type: 'library.snapshot',
              requestId: command.requestId,
              snapshot: {
                artifacts,
                memories: [],
                personalReads: [],
                profile: {
                  preferredName: '',
                  howToAddress: '',
                  timezone: 'UTC',
                  roleTitle: '',
                  workingStyle: '',
                  libraryOnlyHarnesses: {
                    claude: false,
                    codex: false,
                    droid: false,
                    opencode: false,
                  },
                  updatedAt: 1,
                },
                headerPreview: {
                  text: '',
                  charCount: 0,
                  charLimit: 2000,
                  approxTokens: 0,
                  includedRuleCount: 0,
                  truncatedRuleCount: 0,
                  topicCounts: [],
                },
                memoryTidy: { enabled: false, pendingCount: 0, threshold: 10 },
              },
            });
            return;
          case 'library.artifact.search':
            send({
              type: 'library.artifact.search.result',
              requestId: command.requestId,
              artifacts,
            });
            return;
          case 'library.artifact.read': {
            const artifact = artifacts.find(({ id }) => id === command.id);
            if (artifact)
              send({
                type: 'library.artifact.content',
                requestId: command.requestId,
                content: { artifact, version: 1, versions: [], content: artifact.previewText },
              });
            return;
          }
          // Left unanswered, so the chip keeps naming the lead it was given.
          case 'project.lead.set':
            leadSets.push(command.lead);
            return;
          case 'project.message':
            messages.push(command.text);
            reply({ type: 'project.result', requestId: command.requestId, ok: true });
            return;
          case 'approval.respond':
            responses.push({ requestId: command.requestId, outcome: command.outcome });
            return;
          case 'project.answer':
            answers.push({ waitingId: command.waitingId, answer: command.answer });
            reply({ type: 'project.result', requestId: command.requestId, ok: true });
            return;
          // As the sidecar does: the list first, the reply once the folder is gone.
          case 'project.delete':
            send({
              type: 'projects.snapshot',
              projects: projects.filter(({ id }) => id !== command.projectId),
            });
            reply({ type: 'project.result', requestId: command.requestId, ok: true });
            return;
          default:
            return;
        }
      });
    },
  );
  await page.goto(process.env.DROIDEX_TEST_URL || '/');
  await page.getByTestId('sidebar-project').filter({ hasText: project.name }).click();
  await expect(page.getByTestId('project-view')).toBeVisible();
  return {
    messages,
    leadSets,
    answers,
    responses,
    hold: (type: ClientCommand['type']) => {
      holding.add(type);
    },
    release: () => {
      holding.clear();
      held.splice(0).forEach((reply) => {
        reply();
      });
    },
    emit: (event: ServerEvent) => {
      if (!emit) throw new Error('The Projects test bridge is not connected');
      emit(event);
    },
    /** Closes the connection; the app opens a new one. */
    drop: () => {
      drop?.();
    },
  };
}

export function gateWaiting(bridge: Awaited<ReturnType<typeof openProject>>) {
  bridge.emit({
    type: 'approval.requested',
    request: {
      appSessionId: 'worker-2',
      requestId: 'deploy-1',
      kind: 'exec',
      title: 'Run a shell command',
      detail: 'vercel --prod',
      canAlwaysAllow: false,
      raw: null,
    },
  });
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        waiting: [
          {
            id: 'gate-1',
            kind: 'gate',
            taskId: 'T2',
            workerId: 'W2',
            text: 'deploy: vercel --prod',
            options: ['Approve', 'Deny'],
            request: { requestId: 'deploy-1', detail: 'vercel --prod' },
            createdAt: 2,
          },
        ],
      },
    ],
  });
}

export const LEAD = {
  ...session,
  appSessionId: 'lead-1',
  projectTools: 'lead-2' as const,
  cwd: '/repo',
};
