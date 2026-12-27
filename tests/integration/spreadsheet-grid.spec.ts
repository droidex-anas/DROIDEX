import { expect, test, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import type {
  ArtifactRecord,
  ClientCommand,
  LibrarySnapshot,
  ServerEvent,
} from '@droidex/protocol';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

const ROW_COUNT = 500;
const CSV_CONTENT = [
  'name,value,notes',
  ...Array.from(
    { length: ROW_COUNT - 1 },
    (_, i) => `Item ${String(i + 1)},${String((i + 1) * 10)},Note ${String(i + 1)}`,
  ),
].join('\n');

const SHEET_ARTIFACT: ArtifactRecord = {
  id: 'art-large-sheet',
  kind: 'table',
  title: 'Large Sheet.csv',
  mimeType: 'text/csv',
  ext: '.csv',
  sizeBytes: CSV_CONTENT.length,
  authorKind: 'user',
  tags: [],
  previewText: 'name,value,notes\nItem 1,10,Note 1',
  versionCount: 1,
  currentVersion: 1,
  pinned: false,
  archived: false,
  createdAt: Date.UTC(2026, 3, 10, 10),
  updatedAt: Date.UTC(2026, 3, 10, 10),
};

const LIBRARY_SNAPSHOT: LibrarySnapshot = {
  artifacts: [SHEET_ARTIFACT],
  artifactTags: [],
  artifactProjects: [],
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
    activeFiles: 1,
    archivedFiles: 0,
    activeChanges: 0,
    archivedChanges: 0,
    activeMemories: 0,
    retiredMemories: 0,
  },
};

async function setupSheetBridge(page: Page) {
  const sessions = [sessionSummary('chat-a', { title: 'Chat A', cwd: '/repo' })];

  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });

  let sequence = 0;
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      const emit = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'spreadsheet-grid-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };

      socket.onMessage((raw) => {
        if (typeof raw !== 'string') return;
        const command = JSON.parse(raw) as ClientCommand;

        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
        } else if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
        } else if (command.type === 'library.snapshot') {
          emit({
            type: 'library.snapshot',
            requestId: command.requestId,
            snapshot: LIBRARY_SNAPSHOT,
          });
        } else if (command.type === 'library.artifact.read') {
          emit({
            type: 'library.artifact.content',
            requestId: command.requestId,
            content: {
              artifact: SHEET_ARTIFACT,
              version: 1,
              versions: [],
              content: CSV_CONTENT,
            },
          });
        }
      });
    },
  );
}

test('cell being edited survives scrolling out of the mounted range', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setupSheetBridge(page);
  await page.goto(appUrl);

  await page.getByRole('button', { name: 'Library' }).click();
  await page.getByText('Large Sheet.csv').first().click();

  const table = page.locator('table[aria-rowcount]');
  await expect(table).toBeVisible();

  // Only a viewport slice of the 500+ rows should be mounted.
  const mountedBefore = await page.locator('tbody tr[aria-rowindex]').count();
  expect(mountedBefore).toBeLessThan(80);

  // Open row 2, column B (aria-rowindex=3, 3rd td) for editing and type new text.
  await page.locator('tbody tr[aria-rowindex="3"] td').nth(2).dblclick();
  const cellInput = page.locator('tbody input[type="text"]');
  await expect(cellInput).toBeFocused();
  await cellInput.fill('draft-survives-scroll');

  // Scroll the grid far past the editing row so row 2 leaves the virtual window.
  await table.locator('..').evaluate((el) => {
    el.scrollTop = 10_000;
  });

  // Neighboring rows unmount once scrolled away, while the editing row stays mounted and focused.
  await expect(page.locator('tbody tr[aria-rowindex="5"]')).toHaveCount(0);
  await expect(cellInput).toBeAttached();
  await expect(cellInput).toBeFocused();
  await expect(cellInput).toHaveValue('draft-survives-scroll');
});

test('Escape brings back the value a typed key replaced', async ({ page }) => {
  await setupSheetBridge(page);
  await page.goto(appUrl);
  await page.getByRole('button', { name: 'Library' }).click();
  await page.getByText('Large Sheet.csv').first().click();

  const cell = page.locator('tbody tr[aria-rowindex="3"] td').nth(2);
  await expect(cell).toHaveText('10');
  await cell.click();
  await page.keyboard.press('x');
  await expect(cell.locator('input')).toHaveValue('x');
  await page.keyboard.press('Escape');
  await expect(cell).toHaveText('10');
});
