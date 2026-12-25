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

test('attaches multiple Library items alongside an existing draft and sends exact pinned versions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const bridge = await setupLibraryBridge(page);
  await page.goto(appUrl);

  // Open Chat B and type an existing draft first.
  await page.locator('[data-testid="session-row"][data-app-session-id="chat-b"]').click();
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await expect(composer).toBeVisible();
  await composer.click();
  await composer.pressSequentially('Review these alongside my notes');
  await expect(composer).toHaveText('Review these alongside my notes');

  // Open + menu -> Library.
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  const addDialog = page.getByRole('dialog', { name: 'Add to this prompt' });
  await expect(addDialog.getByText('Library files', { exact: true })).toBeVisible();
  await addDialog.getByText('Library files', { exact: true }).click();

  // Picker defaults to "This project", showing only project-scoped artifacts (doc + png), not external CSV.
  const picker = page.getByRole('dialog', { name: 'Attach from Library' });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('radio', { name: 'This project' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(picker.getByText('Architecture Spec.md')).toBeVisible();
  await expect(picker.getByText('System Diagram.png')).toBeVisible();
  await expect(picker.getByText('Chat A · Spec Author').first()).toBeVisible();
  await expect(picker.getByText('Q1 Metrics.csv')).toHaveCount(0);

  // Switching to Recent shows cross-project artifacts; search narrows results live.
  await picker.getByRole('radio', { name: 'Recent' }).click();
  await expect(picker.getByText('Q1 Metrics.csv')).toBeVisible();
  const searchBox = picker.getByRole('combobox', { name: 'Search Library artifacts' });
  await searchBox.fill('Metrics');
  await expect(picker.getByText('Q1 Metrics.csv')).toBeVisible();
  await expect(picker.getByText('Architecture Spec.md')).toHaveCount(0);

  // Clear search, switch back to This project, and multi-select both doc and image.
  await searchBox.fill('');
  await picker.getByRole('radio', { name: 'This project' }).click();
  await expect(picker.getByText('Architecture Spec.md')).toBeVisible();

  await picker.getByRole('option', { name: /Architecture Spec\.md/ }).click();
  await picker.getByRole('option', { name: /System Diagram\.png/ }).click();
  await expect(picker.getByRole('button', { name: 'Attach 2' })).toBeEnabled();
  await picker.getByRole('button', { name: 'Attach 2' }).click();

  // Picker closes, existing draft text is preserved, both removable chips appear, no early send or navigation.
  await expect(picker).toHaveCount(0);
  await expect(composer).toHaveText('Review these alongside my notes');
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove System Diagram.png' })).toBeVisible();
  expect(bridge.commands.filter((c) => c.type === 'session.send')).toHaveLength(0);

  // Send transmits the exact pinned versions and keeps the user's draft text.
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect.poll(() => bridge.commands.filter((c) => c.type === 'session.send').length).toBe(1);
  const sendCmd = bridge.commands.find((c) => c.type === 'session.send');
  expect(sendCmd).toMatchObject({
    type: 'session.send',
    appSessionId: 'chat-b',
    libraryAttachments: [
      { artifactId: 'art-spec-doc', version: 2, title: 'Architecture Spec.md', kind: 'doc' },
      { artifactId: 'art-diagram-png', version: 1, title: 'System Diagram.png', kind: 'image' },
    ],
  });
  expect(sendCmd && 'text' in sendCmd ? sendCmd.text : '').toContain(
    'Review these alongside my notes',
  );
});

test('switching chats closes an open Library picker and missing files abort send without losing the draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const bridge = await setupLibraryBridge(page);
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

  // Switch back to Chat B, attach doc, then simulate missing file before Send.
  await rowB.click();
  await expect(composer).toHaveText('Keep this draft safe');
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Library files', { exact: true })
    .click();
  await expect(picker).toBeVisible();
  await picker.getByRole('option', { name: /Architecture Spec\.md/ }).click();
  await picker.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toBeVisible();

  // File vanishes before Send.
  bridge.setMissingIds(['art-spec-doc']);
  await page.getByRole('button', { name: 'Send prompt' }).click();

  // Send must abort, draft text and chip stay intact, and error feedback appears.
  await expect(page.getByText(/no longer on disk/i)).toBeVisible();
  await expect(composer).toHaveText('Keep this draft safe');
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toBeVisible();
  expect(bridge.commands.filter((c) => c.type === 'session.send')).toHaveLength(0);
});

test('the Library picker works from the keyboard alone', async ({ page }) => {
  const bridge = await setupLibraryBridge(page);
  await page.goto(appUrl);
  await page.locator('[data-testid="session-row"][data-app-session-id="chat-b"]').click();
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await composer.click();
  await composer.pressSequentially('Compare these');

  const picker = page.getByRole('dialog', { name: 'Attach from Library' });
  const search = picker.getByRole('combobox', { name: 'Search Library artifacts' });
  const openPicker = async () => {
    await page.getByRole('button', { name: 'Add files or a plugin' }).click();
    await page.getByRole('combobox', { name: 'Search what to add' }).fill('Library files');
    await page.keyboard.press('Enter');
  };
  await openPicker();
  await expect(picker.getByRole('option')).toHaveCount(2);
  await expect(search).toBeFocused();

  // Backspace with nothing typed returns to the add menu.
  await search.press('Backspace');
  await expect(picker).toHaveCount(0);
  const addMenu = page.getByRole('dialog', { name: 'Add to this prompt' });
  await expect(addMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(addMenu).toHaveCount(0);

  // Shift+Enter picks, plain Enter attaches every pick.
  await openPicker();
  await expect(picker.getByRole('option')).toHaveCount(2);
  await search.press('Shift+Enter');
  await search.press('ArrowDown');
  await search.press('Shift+Enter');
  await expect(picker.getByRole('button', { name: 'Attach 2' })).toBeEnabled();
  await search.press('Enter');

  await expect(picker).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove System Diagram.png' })).toBeVisible();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveText('Compare these');
  expect(bridge.commands.filter((c) => c.type === 'session.send')).toHaveLength(0);
});

test('a project folder opens on its own files and Escape returns to the Library', async ({
  page,
}) => {
  await setupLibraryBridge(page);
  await page.goto(appUrl);
  await page.getByRole('button', { name: 'Library', exact: true }).first().click();

  const files = page.getByRole('region', { name: 'Artifacts gallery' });
  await expect(files.getByText('Architecture Spec.md')).toBeVisible();
  const folder = page.getByRole('button', { name: /^External Analytics/ });
  await folder.press('Enter');

  await expect(page.getByRole('heading', { name: 'External Analytics' })).toBeVisible();
  await expect(files.getByText('Q1 Metrics.csv')).toBeVisible();
  await expect(files.getByText('Architecture Spec.md')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(files.getByText('Architecture Spec.md')).toBeVisible();
  await expect(folder).toBeFocused();

  // A search that hides the folders and brings them back keeps its focus.
  const search = page.getByRole('textbox', { name: 'Search artifacts' });
  await search.fill('nothing like this');
  await expect(folder).toHaveCount(0);
  await search.fill('');
  await expect(folder).toBeVisible();
  await expect(search).toBeFocused();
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

test('a Library doc opens beside the chat from the draft and from the sent message', async ({
  page,
}) => {
  const bridge = await setupLibraryBridge(page);
  await page.goto(appUrl);
  await page.locator('[data-testid="session-row"][data-app-session-id="chat-b"]').click();
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Library files', { exact: true })
    .click();
  const picker = page.getByRole('dialog', { name: 'Attach from Library' });
  await picker.getByRole('option', { name: /Architecture Spec\.md/ }).click();
  await picker.getByRole('button', { name: /^Attach/ }).click();

  const card = page.getByRole('button', { name: 'View Architecture Spec.md' });
  const tab = page.getByRole('tab', { name: 'Architecture Spec.md' });
  const doc = page.getByLabel('Document content');
  await card.click();
  await expect(tab).toBeVisible();
  await expect(doc.getByText('Exact pinned version 2 content.')).toBeVisible();
  await page.getByRole('button', { name: 'Close Architecture Spec.md' }).click();
  await expect(tab).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toBeAttached();

  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect.poll(() => bridge.commands.some((c) => c.type === 'session.send')).toBe(true);
  await expect(page.getByRole('button', { name: 'Remove Architecture Spec.md' })).toHaveCount(0);
  await card.click();
  await expect(tab).toBeVisible();
  await expect(doc.getByText('Exact pinned version 2 content.')).toBeVisible();
});
