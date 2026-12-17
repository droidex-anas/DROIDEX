import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

type RecordedCommand = {
  type: string;
  parentAppSessionId?: string;
  childSessionId?: string;
  text?: string;
  cursor?: string;
  factoryApiKeyConfigured?: boolean;
  droidPathConfigured?: boolean;
};

interface SmokeResources {
  smokeHome: string;
  app?: ElectronApplication;
}

async function cleanupSmokeResources(resources: SmokeResources): Promise<void> {
  try {
    await resources.app?.close();
  } finally {
    rmSync(resources.smokeHome, { recursive: true, force: true });
  }
}

function recordedCommands(logPath: string): RecordedCommand[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecordedCommand);
}

async function waitForCommand(
  logPath: string,
  predicate: (command: RecordedCommand) => boolean,
): Promise<RecordedCommand> {
  await expect
    .poll(() => recordedCommands(logPath).find(predicate), { timeout: 10_000 })
    .not.toBeUndefined();
  return recordedCommands(logPath).find(predicate)!;
}

async function mountedFeedRows(page: Page): Promise<number> {
  return page.evaluate(() => {
    const performanceApi = Reflect.get(window, '__droidexPerf');
    if (typeof performanceApi !== 'object' || performanceApi === null) return -1;
    const getSnapshot = Reflect.get(performanceApi, 'getSnapshot');
    if (typeof getSnapshot !== 'function') return -1;
    const snapshot = Reflect.apply(getSnapshot, performanceApi, []);
    if (typeof snapshot !== 'object' || snapshot === null) return -1;
    const count = Reflect.get(snapshot, 'mountedFeedRows');
    return typeof count === 'number' ? count : -1;
  });
}

test('[E2] parent-scoped child navigation and visible commands', async () => {
  for (const artifact of [
    'dist/index.html',
    'electron/main.cjs',
    'sidecar/test-fixtures/childSessionsSidecar.mjs',
  ]) {
    assert.ok(existsSync(artifact), `missing ${artifact}`);
  }

  const smokeHome = mkdtempSync(path.join(tmpdir(), 'droid-control-child-sessions-'));
  const profile = {
    config: path.join(smokeHome, 'config'),
    data: path.join(smokeHome, 'data'),
    localAppData: path.join(smokeHome, 'local-app-data'),
    roamingAppData: path.join(smokeHome, 'roaming-app-data'),
    userData: path.join(smokeHome, 'user-data'),
  };
  for (const directory of Object.values(profile)) mkdirSync(directory, { recursive: true });

  const commandLog = path.join(smokeHome, 'commands.jsonl');
  const bootstrapUrl = `data:text/html;charset=utf-8,${encodeURIComponent(
    '<!doctype html><html><body>Child-session smoke bootstrap</body></html>',
  )}`;
  const unauthenticatedEnvironment = { ...process.env };
  delete unauthenticatedEnvironment.FACTORY_API_KEY;
  delete unauthenticatedEnvironment.DROID_PATH;

  const resources: SmokeResources = { smokeHome };
  try {
    const launchEnvironment = {
      ...unauthenticatedEnvironment,
      HOME: smokeHome,
      USERPROFILE: smokeHome,
      XDG_CONFIG_HOME: profile.config,
      XDG_DATA_HOME: profile.data,
      APPDATA: profile.roamingAppData,
      LOCALAPPDATA: profile.localAppData,
      DROIDEX_USER_DATA_DIR: profile.userData,
      ELECTRON_START_URL: bootstrapUrl,
      SIDECAR_ENTRY: path.resolve('sidecar/test-fixtures/childSessionsSidecar.mjs'),
      BRIDGE_PORT: '0',
      CHILD_SESSIONS_SMOKE_LOG: commandLog,
      NODE_BIN: process.execPath,
    };
    const app = await electron.launch({
      args: [path.resolve('electron/main.cjs'), `--user-data-dir=${profile.userData}`],
      cwd: process.cwd(),
      env: launchEnvironment,
    });
    resources.app = app;
    const page = await app.firstWindow();
    await page.evaluate(async () => {
      await window.droidex!.setOnboarding({
        completed: true,
        cliAutoUpdate: false,
        appAutoUpdate: false,
      });
    });
    await page.goto(pathToFileURL(path.resolve('dist/index.html')).href);

    const fixtureStart = await waitForCommand(
      commandLog,
      (command) => command.type === 'fixture.start',
    );
    assert.equal(fixtureStart.factoryApiKeyConfigured, false);
    assert.equal(fixtureStart.droidPathConfigured, false);

    const leftNavigation = page.getByTestId('left-navigation');
    await expect(leftNavigation.getByText('Parent Alpha', { exact: true })).toBeVisible();
    await expect(leftNavigation.getByText('Parent Beta', { exact: true })).toBeVisible();
    await expect(leftNavigation.getByText('Alpha Worker Shared', { exact: true })).toHaveCount(0);
    await expect(leftNavigation.locator('[data-app-session-id]')).toHaveCount(2);

    await leftNavigation.locator('[data-app-session-id="parent-alpha"]').click();
    const chat = page.getByTestId('chat-view');
    const conversationScroll = chat.locator('div.overflow-y-auto').first();
    await expect(chat.getByText('ALPHA PRIMARY OUTPUT', { exact: true })).toBeVisible();

    const rightPanel = page.getByTestId('right-context-panel');
    await expect(rightPanel).toBeVisible();
    const subagentsSummary = rightPanel.getByTestId('subagents-summary');
    const subagents = page.getByRole('dialog', { name: 'Subagents', exact: true });
    await subagentsSummary.click();
    await expect(subagents.locator('[data-child-session-id]')).toHaveCount(3);
    await expect(subagents.getByText('Alpha Worker Shared', { exact: true })).toBeVisible();
    await expect(subagents.getByText('Alpha Worker Two', { exact: true })).toBeVisible();
    await expect(subagents.getByText('Alpha Historical Worker', { exact: true })).toBeVisible();

    const alphaShared = subagents.locator('[data-child-session-id="shared-child"]');
    const alphaSibling = subagents.locator('[data-child-session-id="alpha-sibling"]');
    await alphaShared.locator('button').first().click();
    await subagentsSummary.click();
    await alphaSibling.locator('button').first().click();
    await expect(chat.getByText('ALPHA CHILD TWO OUTPUT', { exact: false })).toBeVisible();
    await expect(chat.getByText('ALPHA PRIMARY OUTPUT', { exact: true })).toHaveCount(0);
    await expect(chat.getByText('Alpha Worker Two', { exact: true })).toBeVisible();

    await expect
      .poll(async () => {
        const domRows = await conversationScroll.locator('[data-feed-row-id]').count();
        const measuredRows = await mountedFeedRows(page);
        return measuredRows === domRows && domRows > 0 && domRows < 80;
      })
      .toBe(true);
    await expect
      .poll(() =>
        conversationScroll
          .locator('[data-feed-row-id]')
          .evaluateAll(
            (rows) =>
              rows.filter(
                (row) =>
                  row instanceof HTMLElement && Boolean(row.style.opacity || row.style.transform),
              ).length,
          ),
      )
      .toBe(0);

    await conversationScroll.evaluate((element) => {
      element.scrollTop = 300;
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    const anchor = await conversationScroll.evaluate((element) => {
      const root = element.getBoundingClientRect();
      const row = Array.from(element.querySelectorAll<HTMLElement>('[data-feed-row-id]')).find(
        (candidate) => candidate.getBoundingClientRect().bottom > root.top + 1,
      );
      if (!row?.dataset.feedRowId) throw new Error('No visible child transcript row found.');
      return {
        rowId: row.dataset.feedRowId,
        offsetTop: row.getBoundingClientRect().top - root.top,
      };
    });
    await waitForCommand(
      commandLog,
      (command) =>
        command.type === 'child.loadHistory' &&
        command.parentAppSessionId === 'parent-alpha' &&
        command.childSessionId === 'alpha-sibling' &&
        command.cursor === 'alpha-sibling:120',
    );
    await expect
      .poll(async () => {
        const domRows = await conversationScroll.locator('[data-feed-row-id]').count();
        const measuredRows = await mountedFeedRows(page);
        return measuredRows === domRows && domRows > 0 && domRows < 80;
      })
      .toBe(true);
    await expect
      .poll(async () => {
        const offsetTop = await conversationScroll.evaluate((element, rowId) => {
          const row = Array.from(element.querySelectorAll<HTMLElement>('[data-feed-row-id]')).find(
            (candidate) => candidate.dataset.feedRowId === rowId,
          );
          if (!row) throw new Error(`Child transcript row ${rowId} was not preserved.`);
          return row.getBoundingClientRect().top - element.getBoundingClientRect().top;
        }, anchor.rowId);
        return Math.abs(offsetTop - anchor.offsetTop);
      })
      .toBeLessThan(1);

    await chat.getByRole('button', { name: /^Back to / }).click();
    await expect(chat.getByText('ALPHA PRIMARY OUTPUT', { exact: true })).toBeVisible();
    await expect(chat.getByText('ALPHA CHILD TWO OUTPUT', { exact: false })).toHaveCount(0);
    await subagentsSummary.click();
    await alphaSibling.locator('button').first().click();
    await expect(chat.getByText('Alpha Worker Two', { exact: true })).toBeVisible();
    await conversationScroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await expect(chat.getByText('ALPHA CHILD TWO OUTPUT', { exact: false })).toBeVisible();

    const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await composer.fill('STEER EXACT CHILD');
    await composer.press('Control+Enter');
    await waitForCommand(
      commandLog,
      (command) =>
        command.type === 'child.send' &&
        command.parentAppSessionId === 'parent-alpha' &&
        command.childSessionId === 'alpha-sibling' &&
        command.text === 'STEER EXACT CHILD',
    );
    await chat.getByTitle('Stop child session').click();
    await waitForCommand(
      commandLog,
      (command) =>
        command.type === 'child.interrupt' &&
        command.parentAppSessionId === 'parent-alpha' &&
        command.childSessionId === 'alpha-sibling',
    );

    await conversationScroll.evaluate((element) => {
      element.scrollTop = 300;
      element.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await waitForCommand(
      commandLog,
      (command) =>
        command.type === 'child.loadHistory' &&
        command.parentAppSessionId === 'parent-alpha' &&
        command.childSessionId === 'alpha-sibling' &&
        command.cursor === 'alpha-sibling:60',
    );
    await leftNavigation.locator('[data-app-session-id="parent-beta"]').click();
    await expect(chat.getByText('BETA PRIMARY OUTPUT', { exact: true })).toBeVisible();
    await expect(chat.getByText('ALPHA CHILD HISTORY 0001', { exact: false })).toHaveCount(0);
    await subagentsSummary.click();
    await expect(subagents.locator('[data-child-session-id]')).toHaveCount(1);
    await expect(subagents.getByText('Beta Worker Shared', { exact: true })).toBeVisible();
    await expect(subagents.getByText('Alpha Worker Shared', { exact: true })).toHaveCount(0);

    const betaShared = subagents.locator('[data-child-session-id="shared-child"]');
    await betaShared.locator('button').first().click();
    await expect(chat.getByText('BETA SHARED CHILD OUTPUT', { exact: true })).toBeVisible();
    await expect(chat.getByText('ALPHA SHARED CHILD OUTPUT', { exact: true })).toHaveCount(0);
    await expect(leftNavigation.getByText('Beta Worker Shared', { exact: true })).toHaveCount(0);

    await leftNavigation.locator('[data-app-session-id="parent-alpha"]').click();
    await subagentsSummary.click();
    const alphaHistorical = subagents.locator('[data-child-session-id="alpha-history"]');
    await alphaHistorical.locator('button').first().click();
    await expect(chat.getByText('ALPHA HISTORICAL OUTPUT', { exact: true })).toBeVisible();
    await leftNavigation.locator('[data-app-session-id="parent-beta"]').click();
    await expect(chat.getByText('BETA PRIMARY OUTPUT', { exact: true })).toBeVisible();
    await leftNavigation.locator('[data-app-session-id="parent-alpha"]').click();
    await subagentsSummary.click();
    await alphaHistorical.locator('button').first().click();
    await expect(chat.getByText('ALPHA HISTORICAL OUTPUT', { exact: true })).toBeVisible();
    await expect
      .poll(
        () =>
          recordedCommands(commandLog).filter(
            (command) =>
              command.type === 'child.loadHistory' &&
              command.parentAppSessionId === 'parent-alpha' &&
              command.childSessionId === 'alpha-history' &&
              !command.cursor,
          ).length,
      )
      .toBe(1);
  } finally {
    await cleanupSmokeResources(resources);
  }
});
