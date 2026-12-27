import { expect, test, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import type {
  ArtifactRecord,
  ClientCommand,
  LibraryAttachmentCheckResult,
  LibrarySnapshot,
  ServerEvent,
} from '@droidex/protocol';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

function libraryFile(
  file: Pick<ArtifactRecord, 'id' | 'kind' | 'title' | 'mimeType' | 'ext'> &
    Partial<ArtifactRecord>,
): ArtifactRecord {
  return {
    sizeBytes: 4096,
    authorKind: 'agent',
    tags: [],
    previewText: '',
    versionCount: 1,
    currentVersion: 1,
    pinned: false,
    archived: false,
    createdAt: Date.UTC(2026, 3, 10, 10),
    updatedAt: Date.UTC(2026, 3, 10, 10),
    ...file,
  };
}

const ARTIFACT_DOC = libraryFile({
  id: 'art-spec-doc',
  kind: 'doc',
  title: 'Architecture Spec.md',
  mimeType: 'text/markdown',
  ext: '.md',
  tags: ['architecture'],
  appSessionId: 'chat-a',
  threadTitle: 'Chat A · Spec Author',
  sourcePath: '/repo/docs/architecture-spec.md',
  versionCount: 2,
  currentVersion: 2,
  previewText: '# Architecture Spec\nExact pinned version 2 content.',
});

const ARTIFACT_IMG = libraryFile({
  id: 'art-diagram-png',
  kind: 'image',
  title: 'System Diagram.png',
  mimeType: 'image/png',
  ext: '.png',
  appSessionId: 'chat-a',
  threadTitle: 'Chat A · Spec Author',
  sourcePath: '/repo/assets/system-diagram.png',
});

const ARTIFACT_OTHER_PROJECT = libraryFile({
  id: 'art-other-csv',
  kind: 'table',
  title: 'Q1 Metrics.csv',
  mimeType: 'text/csv',
  ext: '.csv',
  projectId: 'analytics',
  projectTitle: 'External Analytics',
  appSessionId: 'chat-other',
  threadTitle: 'Analytics Sync',
  sourcePath: '/other-repo/q1-metrics.csv',
  previewText: 'month,revenue\nJan,1200',
});

const ALL_ARTIFACTS = [ARTIFACT_DOC, ARTIFACT_IMG, ARTIFACT_OTHER_PROJECT];

const LIBRARY_SNAPSHOT: LibrarySnapshot = {
  artifacts: ALL_ARTIFACTS,
  artifactTags: [],
  artifactProjects: [
    {
      projectId: 'analytics',
      projectTitle: 'External Analytics',
      count: 1,
      kinds: { table: 1 },
      createdAt: ARTIFACT_OTHER_PROJECT.createdAt,
      updatedAt: ARTIFACT_OTHER_PROJECT.updatedAt,
    },
  ],
  memories: [],
  personalReads: [],
  profile: {
    preferredName: '',
    howToAddress: '',
    timezone: '',
    roleTitle: '',
    workingStyle: '',
    libraryOnlyHarnesses: {},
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
  memoryTidy: { enabled: false, pendingCount: 0, threshold: 20 },
  counts: {
    activeFiles: ALL_ARTIFACTS.length,
    archivedFiles: 0,
    activeChanges: 0,
    archivedChanges: 0,
    activeMemories: 0,
    retiredMemories: 0,
  },
};

// Minimal 1x1 PNG so image thumbnails render cleanly without needing a live sidecar HTTP server.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=',
  'base64',
);

interface BridgeHarness {
  commands: ClientCommand[];
  setMissingIds: (ids: string[]) => void;
  /** Holds the answers to file checks until the returned function is called. */
  holdChecks: () => () => void;
  /** Ends the turn running in Chat B. */
  finishTurn: () => void;
}

async function setupLibraryBridge(
  page: Page,
  receiver: Partial<ReturnType<typeof sessionSummary>> = {},
): Promise<BridgeHarness> {
  const commands: ClientCommand[] = [];
  let missingIds = new Set<string>();

  const sessions = [
    sessionSummary('chat-a', { title: 'Chat A · Spec Author', cwd: '/repo' }),
    sessionSummary('chat-b', { title: 'Chat B · Receiver', cwd: '/repo', ...receiver }),
  ];

  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });

  await page.route('**/library/objects/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: TINY_PNG,
    });
  });

  let sequence = 0;
  let emit: (event: ServerEvent) => void = () => undefined;
  let heldCheck: Promise<void> | null = null;
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      emit = (event) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'library-attach-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };

      socket.onMessage((raw) => {
        if (typeof raw !== 'string') return;
        const command = JSON.parse(raw) as ClientCommand;
        commands.push(command);

        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
          return;
        }

        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
          return;
        }

        if (command.type === 'library.snapshot') {
          emit({
            type: 'library.snapshot',
            requestId: command.requestId,
            snapshot: LIBRARY_SNAPSHOT,
          });
          return;
        }

        if (command.type === 'library.artifact.search') {
          const q = (command.query ?? '').trim().toLowerCase();
          const filtered = ALL_ARTIFACTS.filter((item) => {
            if (command.excludeKind && item.kind === command.excludeKind) return false;
            if (command.projectId && item.projectId !== command.projectId) return false;
            if (!q) return true;
            return (
              item.title.toLowerCase().includes(q) ||
              (item.threadTitle ?? '').toLowerCase().includes(q) ||
              item.tags.some((t) => t.toLowerCase().includes(q))
            );
          });
          emit({
            type: 'library.artifact.search.result',
            requestId: command.requestId,
            artifacts: filtered,
          });
          return;
        }

        if (command.type === 'library.artifact.read') {
          const artifact = ALL_ARTIFACTS.find((item) => item.id === command.id);
          if (!artifact) return;
          emit({
            type: 'library.artifact.content',
            requestId: command.requestId,
            content: {
              artifact,
              version: command.version ?? artifact.currentVersion,
              versions: [],
              content: artifact.previewText,
            },
          });
          return;
        }

        if (command.type === 'library.artifact.resolve') {
          const results: LibraryAttachmentCheckResult[] = command.attachments.map((ref) =>
            missingIds.has(ref.artifactId)
              ? {
                  artifactId: ref.artifactId,
                  version: ref.version,
                  ok: false,
                  reason: 'file_missing',
                  message: `Attached file "${ref.title ?? ref.artifactId}" is no longer on disk.`,
                }
              : {
                  artifactId: ref.artifactId,
                  version: ref.version,
                  ok: true,
                  title: ref.title ?? ref.artifactId,
                  kind: ref.kind ?? 'file',
                  mimeType: ref.mimeType ?? 'application/octet-stream',
                },
          );
          const answer = () => {
            emit({
              type: 'library.artifact.resolve.result',
              requestId: command.requestId,
              results,
            });
          };
          if (heldCheck) void heldCheck.then(answer);
          else answer();
        }
      });
    },
  );

  return {
    commands,
    setMissingIds: (ids: string[]) => {
      missingIds = new Set(ids);
    },
    holdChecks: () => {
      const held = Promise.withResolvers<void>();
      heldCheck = held.promise;
      return () => {
        heldCheck = null;
        held.resolve();
      };
    },
    finishTurn: () => {
      emit({
        type: 'session.updated',
        session: { ...sessions[1], phase: 'idle', streaming: false },
      });
    },
  };
}

test('switching chats closes an open Library picker without attaching', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await setupLibraryBridge(page);
  await page.goto(appUrl);

  const rowA = page.locator('[data-testid="session-row"][data-app-session-id="chat-a"]');
  const rowB = page.locator('[data-testid="session-row"][data-app-session-id="chat-b"]');
  await rowB.click();
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await composer.click();
  await composer.pressSequentially('Keep this draft safe');

  // Open Library picker on Chat B, then switch to Chat A — picker must close without attaching.
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Library files', { exact: true })
    .click();
  const picker = page.getByRole('dialog', { name: 'Attach from Library' });
  await expect(picker).toBeVisible();

  await rowA.click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toHaveCount(0);

  await rowB.click();
  await expect(composer).toHaveText('Keep this draft safe');
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toHaveCount(0);
});

test('a queued prompt names its Library files and gives them back when it is edited', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const bridge = await setupLibraryBridge(page, { phase: 'running', streaming: true });
  await page.goto(appUrl);
  await page.locator('[data-testid="session-row"][data-app-session-id="chat-b"]').click();
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await composer.click();
  await composer.pressSequentially('Compare with the spec');
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Library files', { exact: true })
    .click();
  const picker = page.getByRole('dialog', { name: 'Attach from Library' });
  await picker.getByRole('option', { name: /Architecture Spec\.md/ }).click();
  await picker.getByRole('button', { name: 'Attach', exact: true }).click();
  const removeChip = page.getByRole('button', { name: 'Remove Architecture Spec.md' });
  await expect(removeChip).toBeVisible();

  await composer.click();
  await composer.press('ControlOrMeta+Enter');
  await expect(page.getByText('Queued · sends after the current turn')).toBeVisible();
  await expect(removeChip).toHaveCount(0);
  const waiting = page.getByText('Architecture Spec.md', { exact: true });
  await expect(waiting).toBeVisible();

  await waiting.hover();
  await page.getByRole('button', { name: 'Edit in composer' }).click();
  await expect(removeChip).toBeVisible();
  // Only the words the user typed return to the draft, not the block for the agent.
  await expect(composer).toHaveText('Compare with the spec');
  const sent = () => bridge.commands.filter((c) => c.type === 'session.send');
  expect(sent()).toHaveLength(0);

  // Queued again, it waits when its file is gone by the time its turn comes.
  await composer.press('ControlOrMeta+Enter');
  await expect(removeChip).toHaveCount(0);
  bridge.setMissingIds(['art-spec-doc']);
  bridge.finishTurn();
  await expect(page.getByText(/Your queued prompt was not sent.*no longer on disk/)).toBeVisible();
  await expect(waiting).toBeVisible();
  expect(sent()).toHaveLength(0);

  // Back in the draft with its file found again, it goes at the version it was attached at.
  bridge.setMissingIds([]);
  await waiting.hover();
  await page.getByRole('button', { name: 'Edit in composer' }).click();
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect.poll(sent).toEqual([
    expect.objectContaining({
      libraryAttachments: [expect.objectContaining({ artifactId: 'art-spec-doc', version: 2 })],
    }),
  ]);
});

test('Escape while the files are being checked attaches nothing', async ({ page }) => {
  const bridge = await setupLibraryBridge(page);
  await page.goto(appUrl);
  await page.locator('[data-testid="session-row"][data-app-session-id="chat-b"]').click();
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Library files', { exact: true })
    .click();
  const picker = page.getByRole('dialog', { name: 'Attach from Library' });
  const option = picker.getByRole('option', { name: /Architecture Spec\.md/ });
  await expect(option).toHaveAttribute('aria-selected', 'false');
  await option.click();
  await expect(option).toHaveAttribute('aria-selected', 'true');

  const release = bridge.holdChecks();
  await picker.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect
    .poll(() => bridge.commands.some((c) => c.type === 'library.artifact.resolve'))
    .toBe(true);
  // The menu is still fading out, so its content is mounted, when the answer comes.
  await page.keyboard.press('Escape');
  release();
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toHaveCount(0);
});
