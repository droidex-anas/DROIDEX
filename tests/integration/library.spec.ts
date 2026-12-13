import { expect, test, type Page } from '@playwright/test';
import type {
  ArtifactRecord,
  LibraryCommand,
  LibrarySnapshot,
  MemoryEntry,
  ServerEvent,
} from '@droidex/protocol';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

function docArtifact(
  id: string,
  title: string,
  overrides: Partial<ArtifactRecord> = {},
): ArtifactRecord {
  const now = Date.now();
  return {
    id,
    kind: 'doc',
    title,
    mimeType: 'text/markdown',
    ext: '.md',
    sizeBytes: 32,
    authorKind: 'user',
    tags: [],
    previewText: `# ${title}`,
    versionCount: 1,
    currentVersion: 1,
    pinned: false,
    archived: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function baseSnapshot(overrides: Partial<LibrarySnapshot> = {}): LibrarySnapshot {
  return {
    artifacts: [],
    memories: [],
    personalReads: [],
    profile: {
      preferredName: '',
      howToAddress: '',
      timezone: '',
      roleTitle: '',
      workingStyle: '',
      libraryOnlyHarnesses: { claude: false, codex: false, droid: false, opencode: false },
      updatedAt: 0,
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
    memoryTidy: { enabled: false, pendingCount: 0, threshold: 25 },
    ...overrides,
  };
}

async function setupLibraryBridge(
  page: Page,
  options: {
    snapshot: LibrarySnapshot;
    contents?: Record<string, string>;
    searchArtifacts?: (
      command: Extract<LibraryCommand, { type: 'library.artifact.search' }>,
    ) => ArtifactRecord[];
    holdUpdate?: boolean;
  },
) {
  let snapshot = options.snapshot;
  const commands: LibraryCommand[] = [];
  const pendingUpdates: {
    command: Extract<LibraryCommand, { type: 'library.artifact.update' }>;
    resolve: () => void;
  }[] = [];

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'library-integration-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };

      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const raw: unknown = JSON.parse(message);
        if (typeof raw !== 'object' || raw === null || !('type' in raw)) return;
        const command = raw as { type: string } & Record<string, unknown>;
        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
          return;
        }
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions: [], earlierSessionsByCwd: {} });
          return;
        }
        if (command.type === 'projects.list') {
          emit({ type: 'projects.snapshot', projects: [] });
          return;
        }
        if (!command.type.startsWith('library.')) return;
        const libCmd = raw as LibraryCommand;
        commands.push(libCmd);

        if (libCmd.type === 'library.snapshot') {
          emit({
            type: 'library.snapshot',
            ...(libCmd.requestId ? { requestId: libCmd.requestId } : {}),
            snapshot,
          });
          return;
        }
        if (libCmd.type === 'library.artifact.read') {
          const found =
            snapshot.artifacts.find((a) => a.id === libCmd.id) ??
            docArtifact(libCmd.id, 'Loaded Artifact');
          emit({
            type: 'library.artifact.content',
            requestId: libCmd.requestId,
            content: {
              artifact: found,
              version: found.currentVersion,
              versions: [],
              content: options.contents?.[libCmd.id] ?? `# ${found.title}`,
            },
          });
          return;
        }
        if (libCmd.type === 'library.artifact.search') {
          emit({
            type: 'library.artifact.search.result',
            requestId: libCmd.requestId,
            artifacts: options.searchArtifacts ? options.searchArtifacts(libCmd) : [],
          });
          return;
        }
        if (libCmd.type === 'library.artifact.update') {
          const finish = () => {
            snapshot = {
              ...snapshot,
              artifacts: snapshot.artifacts.map((item) =>
                item.id === libCmd.id
                  ? {
                      ...item,
                      title: libCmd.title ?? item.title,
                      currentVersion: item.currentVersion + 1,
                      versionCount: item.versionCount + 1,
                    }
                  : item,
              ),
            };
            emit({
              type: 'library.snapshot',
              ...(libCmd.requestId ? { requestId: libCmd.requestId } : {}),
              snapshot,
            });
          };
          if (options.holdUpdate) {
            pendingUpdates.push({ command: libCmd, resolve: finish });
          } else {
            finish();
          }
          return;
        }
        if (libCmd.type === 'library.memory.deleteGroup') {
          snapshot = {
            ...snapshot,
            memories: [],
            counts: snapshot.counts
              ? { ...snapshot.counts, activeMemories: 0, retiredMemories: 0 }
              : undefined,
          };
          emit({
            type: 'library.snapshot',
            ...(libCmd.requestId ? { requestId: libCmd.requestId } : {}),
            snapshot,
          });
        }
      });
    },
  );

  return { commands, pendingUpdates };
}

test('pending Save & leave from doc A never closes doc B or discards doc B unsaved edits', async ({
  page,
}) => {
  const docA = docArtifact('doc-a', 'Doc A');
  const docB = docArtifact('doc-b', 'Doc B');
  const { pendingUpdates } = await setupLibraryBridge(page, {
    snapshot: baseSnapshot({
      artifacts: [docA, docB],
      counts: {
        activeFiles: 2,
        archivedFiles: 0,
        activeChanges: 0,
        archivedChanges: 0,
        activeMemories: 0,
        retiredMemories: 0,
      },
    }),
    contents: { 'doc-a': 'Body A', 'doc-b': 'Body B' },
    holdUpdate: true,
  });

  await page.goto(appUrl);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Open Doc A', exact: true }).click();

  const titleInput = page.getByRole('textbox', { name: 'Document title', exact: true });
  await expect(titleInput).toHaveValue('Doc A');
  await titleInput.fill('Doc A edited');

  // Trigger Save & leave on Doc A while its bridge save stays in flight.
  await page.getByRole('button', { name: 'Library', exact: true }).last().click();
  await page.getByRole('button', { name: 'Save & leave', exact: true }).click();
  await expect.poll(() => pendingUpdates.length).toBe(1);
  expect(pendingUpdates[0]?.command.id).toBe('doc-a');

  // Leave Doc A immediately via Discard changes, open Doc B, and start editing Doc B.
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await page.getByRole('button', { name: 'Open Doc B', exact: true }).click();
  await expect(titleInput).toHaveValue('Doc B');
  await titleInput.fill('Doc B unsaved draft');

  // Now let Doc A's delayed save finish: Doc B must stay open with its unsaved draft intact.
  pendingUpdates[0]?.resolve();
  await page.waitForTimeout(150);
  await expect(titleInput).toBeVisible();
  await expect(titleInput).toHaveValue('Doc B unsaved draft');
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
});

test('default Artifacts gallery loads active files via excludeKind when snapshot holds only archived items', async ({
  page,
}) => {
  const archivedDoc = docArtifact('doc-archived', 'Old Archived Spec', { archived: true });
  const activeDoc = docArtifact('doc-active', 'Active Design Spec');
  const { commands } = await setupLibraryBridge(page, {
    snapshot: baseSnapshot({
      artifacts: [archivedDoc],
      counts: {
        activeFiles: 1,
        archivedFiles: 1,
        activeChanges: 5,
        archivedChanges: 0,
        activeMemories: 0,
        retiredMemories: 0,
      },
    }),
    searchArtifacts: (cmd) => (cmd.excludeKind === 'change' ? [activeDoc] : []),
  });

  await page.goto(appUrl);
  await page.getByRole('button', { name: 'Library', exact: true }).click();

  await expect(page.getByText('Active Design Spec')).toBeVisible();
  const searchCmd = commands.find(
    (c): c is Extract<LibraryCommand, { type: 'library.artifact.search' }> =>
      c.type === 'library.artifact.search',
  );
  expect(searchCmd?.excludeKind).toBe('change');
});

test('deleting a memory area sends library.memory.deleteGroup instead of bounded bulkAction ids', async ({
  page,
}) => {
  const now = Date.now();
  const wsMemory: MemoryEntry = {
    id: 'mem-1',
    scope: 'workspace',
    kind: 'fact',
    text: 'Run pnpm test before pushing.',
    topics: [],
    personal: false,
    status: 'active',
    workspaceKey: '/repo/droidex',
    workspaceLabel: 'droidex',
    sourceKind: 'user',
    readCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  const { commands } = await setupLibraryBridge(page, {
    snapshot: baseSnapshot({
      memories: [wsMemory],
      counts: {
        activeFiles: 0,
        archivedFiles: 0,
        activeChanges: 0,
        archivedChanges: 0,
        activeMemories: 1800,
        retiredMemories: 0,
      },
    }),
  });

  await page.goto(appUrl);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('radio', { name: /Memory/ }).click();
  await page.getByText('droidex', { exact: true }).hover();
  await page.getByRole('button', { name: 'Delete droidex', exact: true }).click();

  await expect.poll(() => commands.some((c) => c.type === 'library.memory.deleteGroup')).toBe(true);
  const deleteCmd = commands.find(
    (c): c is Extract<LibraryCommand, { type: 'library.memory.deleteGroup' }> =>
      c.type === 'library.memory.deleteGroup',
  );
  expect(deleteCmd?.target).toEqual({
    kind: 'area',
    scope: 'workspace',
    workspaceKey: '/repo/droidex',
    workspaceLabel: 'droidex',
  });
  expect(commands.some((c) => c.type === 'library.memory.bulkAction')).toBe(false);
});
