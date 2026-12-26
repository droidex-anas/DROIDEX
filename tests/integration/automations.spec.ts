import { expect, test, type Locator, type Page } from '@playwright/test';

import { automationCommandSchema } from '@droidex/protocol/wire';
import { automationBridge, scheduledPrompt, session } from '../fixtures/automationFixtures';
import { pasteAttachment } from './pasteAttachment';

const DST_NOW = Date.parse('2027-03-13T17:00:00Z');

// The chat's own sidebar row, not the first text that happens to match: the
// open chat's header carries the same title.
async function openChat(page: Page, title: string) {
  await page.getByTestId('session-row').filter({ hasText: title }).first().click();
}

async function openConversation(page: Page) {
  await page.goto('/');
  await openChat(page, session.title);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
}

// Scheduling lives in the draft's right-click menu.
async function openSchedule(page: Page) {
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Schedule prompt…' }).click();
}

async function setScheduleTime(surface: Locator, hour: string, minute = '00') {
  await surface.getByRole('textbox', { name: 'Hour', exact: true }).fill(hour);
  const minutes = surface.getByRole('textbox', { name: 'Minute', exact: true });
  await minutes.fill(minute);
  await minutes.press('Tab');
}

function submittedInstant(command: unknown) {
  const mutation = automationCommandSchema.parse(command);
  if (
    mutation.type !== 'automations.update' &&
    mutation.type !== 'automations.create' &&
    mutation.type !== 'automations.confirmProposal'
  ) {
    throw new Error('Expected a schedule submission command.');
  }
  const schedule =
    mutation.type === 'automations.update' ? mutation.patch.schedule : mutation.input?.schedule;
  if (schedule?.kind !== 'once') throw new Error('Expected a one-time schedule command.');
  return new Date(schedule.runAt).toISOString();
}

test.describe('one-time DST-gap schedules', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('Send later blocks nonexistent local time and submits the corrected instant', async ({
    page,
  }) => {
    await page.clock.setFixedTime(DST_NOW);
    const backend = await automationBridge(page, [], [session], { now: DST_NOW });
    await openConversation(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Continue after DST');
    await openSchedule(page);
    const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
    const date = dialog.getByRole('textbox', { name: 'Date, year month day' });
    await date.fill('2027-03-14');
    await date.press('Tab');
    await setScheduleTime(dialog, '03');
    await setScheduleTime(dialog, '02');
    await expect(dialog.getByRole('alert')).toContainText('does not exist');
    const submit = dialog.getByRole('button', { name: 'Schedule prompt', exact: true });
    await expect(submit).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Minute', exact: true }).press('Enter');
    await dialog.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
    expect(backend.requests).toEqual([]);
    await dialog.getByRole('button', { name: 'Tomorrow, 9 AM', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: 'Hour', exact: true })).toHaveValue('09');
    await expect(submit).toBeEnabled();
    await setScheduleTime(dialog, '04', '15');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect.poll(() => backend.requests.length).toBe(1);
    expect(backend.requests[0]).toMatchObject({
      type: 'automations.create',
      input: {
        target: { kind: 'existing-session', appSessionId: session.appSessionId },
      },
    });
    expect(submittedInstant(backend.requests[0])).toBe('2027-03-14T08:15:00.000Z');
    backend.settle(true);
    await expect(dialog).toHaveCount(0);
  });
});

test('scheduling targets the original conversation and preserves drafts until acknowledged', async ({
  page,
}) => {
  const backend = await automationBridge(page);
  await openConversation(page);
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await composer.fill('Continue once the limit resets');
  await composer.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Schedule prompt…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
  await expect(dialog).toContainText('Continue the review');
  await dialog.getByRole('button', { name: 'Tomorrow, 9 AM' }).click();
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  expect(backend.requests[0]).toMatchObject({
    type: 'automations.create',
    input: {
      target: { kind: 'existing-session', appSessionId: session.appSessionId },
      prompt: 'Continue once the limit resets',
      files: [],
      schedule: { kind: 'once' },
    },
  });
  await expect(composer).toHaveText('Continue once the limit resets');
  backend.settle(false);
  await expect(dialog.getByRole('alert')).toContainText('attachment could not be saved');
  await expect(composer).toHaveText('Continue once the limit resets');
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(2);
  await composer.fill('Keep this newer draft');
  backend.settle(true);
  await expect(dialog).toHaveCount(0);
  await expect(composer).toHaveText('Keep this newer draft');
  const scheduled = page.getByRole('region', { name: 'Scheduled prompts', exact: true });
  await expect(scheduled).toContainText('Continue once the limit resets');
  await expect(scheduled).toContainText('Once ·');
  await page.getByTestId('automations-nav').click();
  await expect(page.getByText('Continue once the limit resets', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open target conversation' })).toBeAttached();
});

test('switching chats after create keeps the acknowledgement scoped to its original target', async ({
  page,
}) => {
  const otherSession = { ...session, appSessionId: 'other-target', title: 'Review the design' };
  const backend = await automationBridge(page, [], [session, otherSession]);
  await openConversation(page);
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await composer.fill('Continue the original review later');
  await openSchedule(page);
  const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  await openChat(page, otherSession.title);
  await expect(dialog).toHaveCount(0);
  await composer.fill('Keep this design draft');
  await pasteAttachment(page, () => Promise.resolve('/tmp/notes.txt'));
  await expect(page.getByRole('button', { name: 'Remove file', exact: true })).toBeVisible();
  await composer.focus();
  backend.settle(true);
  await expect(page.getByText('Prompt scheduled.', { exact: true })).toBeVisible();
  await expect(composer).toHaveText('Keep this design draft');
  await expect(page.getByRole('button', { name: 'Remove file', exact: true })).toBeVisible();
  await expect(composer).toBeFocused();
  const scheduled = page.getByRole('region', { name: 'Scheduled prompts', exact: true });
  await expect(scheduled).toHaveCount(0);
  expect(backend.requests).toHaveLength(1);
  expect(backend.requests[0]).toMatchObject({
    type: 'automations.create',
    input: {
      target: { kind: 'existing-session', appSessionId: session.appSessionId },
      prompt: 'Continue the original review later',
      files: [],
    },
  });
  await openChat(page, session.title);
  await expect(scheduled).toContainText('Continue the original review later');
  await expect(composer).not.toContainText('Continue the original review later');
  await openChat(page, otherSession.title);
  await expect(composer).toHaveText('Keep this design draft');
});

test('an unacknowledged save preserves the draft and requires checking Automations before retrying', async ({
  page,
}) => {
  await page.clock.install();
  const backend = await automationBridge(page);
  await openConversation(page);
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await composer.fill('Continue after reset');
  await openSchedule(page);
  const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  await page.clock.fastForward(10_001);
  await expect(dialog.getByRole('alert')).toContainText('Check Automations');
  await expect(dialog.getByRole('button', { name: 'Schedule prompt', exact: true })).toBeDisabled();
  backend.settle(true);
  await expect(composer).toHaveText('Continue after reset');
  await dialog.getByRole('button', { name: 'Close schedule' }).click();
  await page.getByTestId('automations-nav').click();
  await expect(page.getByText('Continue after reset', { exact: true })).toBeVisible();
  expect(backend.requests).toHaveLength(1);
});

test('the unified list bounds mounted rows and edits scheduled prompts without model overrides', async ({
  page,
}) => {
  const backend = await automationBridge(
    page,
    Array.from({ length: 400 }, (_, index) => {
      const automation = scheduledPrompt(index);
      if (index === 1) {
        automation.enabled = false;
        automation.nextRunAt = null;
        automation.lastRunStatus = 'queued';
        automation.lastRunAt = Date.now();
      }
      return automation;
    }),
  );
  await page.goto('/');
  await page.getByTestId('automations-nav').click();
  const list = page.getByRole('list', { name: 'Automations', exact: true });
  await expect(list.getByRole('listitem').first()).toBeVisible();
  expect(await list.getByRole('listitem').count()).toBeLessThan(25);
  await page.getByText('Continue review 0', { exact: true }).click();
  await expect(
    page.getByText('Keeps its model, workspace, and permissions. No new chat is created.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Automation frequency' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  expect(backend.requests[0]).toMatchObject({
    type: 'automations.update',
    id: 'scheduled-0',
    patch: {
      target: { kind: 'existing-session', appSessionId: session.appSessionId },
      modelId: null,
      reasoningEffort: null,
    },
  });
  await expect(page.getByRole('button', { name: 'Close automation editor' })).toHaveCount(0);
  const queuedRow = list.getByRole('listitem').filter({ hasText: 'Continue review 1' }).first();
  await queuedRow.hover();
  await expect(queuedRow.getByRole('button', { name: 'Delete automation' })).toBeEnabled();
  await queuedRow.getByRole('button', { name: 'Cancel pending delivery' }).click();
  await expect.poll(() => backend.requests.length).toBe(2);
  expect(backend.requests[1]).toMatchObject({
    type: 'automations.setEnabled',
    id: 'scheduled-1',
    enabled: false,
  });
  await list.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 100_000);
    await expect(page.getByText('Continue review 399', { exact: true })).toBeInViewport({
      timeout: 250,
    });
  }).toPass();
  expect(await list.getByRole('listitem').count()).toBeLessThan(25);
});
