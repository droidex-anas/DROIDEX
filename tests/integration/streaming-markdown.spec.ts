import { expect, test } from '@playwright/test';
import type { TranscriptEvent } from '@droidex/protocol';
import { sessionSummary } from '../../src/test/sessionSummary';
import { openFiles } from './filesFixture';

test('an app is drawn while it is written, then keeps its frame when streaming settles', async ({
  page,
}) => {
  const emit = await openFiles(page, {
    '/repo': { '': { src: 'directory' }, src: { 'index.ts': 'file' } },
  });
  await page.getByRole('button', { name: /^repo-chat/ }).click();

  const session = sessionSummary('repo-chat', {
    cwd: '/repo',
    phase: 'running',
    streaming: true,
  });
  emit({ type: 'session.updated', session });
  const message: TranscriptEvent = {
    id: 'app-message',
    appSessionId: 'repo-chat',
    sourceSessionId: 'repo-chat',
    role: 'primary',
    kind: 'text',
    textUpdate: { messageId: 'app-message', kind: 'snapshot' },
    text: [
      'Intro.',
      '',
      '```app',
      '<main data-droidex-app-root>Identity probe</main>',
      '```',
      '',
      'After.',
    ].join('\n'),
    ts: 2,
  };
  const chat = page.getByTestId('chat-view');
  const drawing = chat.getByTitle('App being drawn');
  const writing = '```app\n<main data-droidex-app-root>Identity<script>document.body.textContent';
  emit({ type: 'event.appended', event: { ...message, text: `Intro.\n\n${writing}` } });
  await expect(drawing.contentFrame().getByText('Identity', { exact: true })).toBeVisible();

  emit({ type: 'event.appended', event: message });
  const frame = chat.getByTitle('Interactive App block');
  await expect(frame).toBeVisible();
  await expect(drawing).toHaveCount(0);
  await frame.evaluate((element) => {
    Object.defineProperty(element, 'streamedSettlementIdentity', { value: 'kept' });
  });

  emit({ type: 'session.updated', session: { ...session, streaming: false } });
  await expect(page.getByRole('button', { name: 'Copy response' })).toBeVisible();
  await expect
    .poll(() => frame.evaluate((element) => Reflect.get(element, 'streamedSettlementIdentity')))
    .toBe('kept');
});
