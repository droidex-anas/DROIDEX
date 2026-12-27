import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botAnswerDeliveryId } from '../bot/answeredBy.js';
import { reconcileDeliveryFromJsonl } from '../sessionAutomationDelivery.js';
import { createSessionTimelineHarness } from '../testing/sessionTimelineHarness.js';
import { readFullTranscript } from '../testing/sessionTranscriptSupport.js';
import { ProviderTranscriptFile } from './ProviderTranscriptFile.js';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';

function reply(messageId: string, text: string): TranscriptEvent {
  return {
    id: `${messageId}-${text}`,
    appSessionId: 'chat',
    sourceSessionId: 'chat',
    role: 'primary',
    ts: 1,
    kind: 'text',
    text,
    textUpdate: { kind: 'delta', messageId },
  };
}

function transcriptFile(t: TestContext): { file: ProviderTranscriptFile; userData: string } {
  const userData = mkdtempSync(join(tmpdir(), 'provider-transcript-'));
  process.env.DROIDEX_USER_DATA_DIR = userData;
  t.after(() => {
    delete process.env.DROIDEX_USER_DATA_DIR;
    rmSync(userData, { recursive: true, force: true });
  });
  return { file: new ProviderTranscriptFile('chat', () => ({}) as SessionSummary), userData };
}

async function savedTexts(file: ProviderTranscriptFile): Promise<(string | undefined)[]> {
  const events = await readFullTranscript('chat', 'codex', file.path, 'primary');
  return events.map((event) => event.text);
}

test('a line a crash left half-written does not swallow the replies after it', async (t) => {
  const { file, userData } = transcriptFile(t);
  mkdirSync(join(userData, 'provider-sessions'));
  writeFileSync(
    file.path,
    `${JSON.stringify({ type: 'session_start', id: 'chat' })}\n{"type":"message","message":{"rol`,
  );

  for (const [messageId, text] of [
    ['first', 'one'],
    ['second', 'two'],
  ]) {
    file.append(reply(messageId, text));
    await file.flush();
  }

  assert.deepEqual(await savedTexts(file), ['one', 'two']);
});

test('a head line a failed first write cut off is written again', async (t) => {
  const { file, userData } = transcriptFile(t);
  mkdirSync(join(userData, 'provider-sessions'));
  writeFileSync(file.path, '{"type":"session_st');

  file.append(reply('first', 'one'));
  await file.flush();

  const [head] = (await file.read()).split('\n');
  assert.equal(JSON.parse(head).type, 'session_start');
  assert.deepEqual(await savedTexts(file), ['one']);
});

test('a write that fails halfway does not break the replies after it', async (t) => {
  const { file } = transcriptFile(t);
  const append = fsPromises.appendFile;
  const appendFile = t.mock.method(fsPromises, 'appendFile');
  appendFile.mock.mockImplementationOnce(async (path, data) => {
    await append(path, String(data).slice(0, -10));
    throw new Error('disk full');
  });
  syncBuiltinESMExports();
  t.after(() => {
    appendFile.mock.restore();
    syncBuiltinESMExports();
  });

  file.append(reply('first', 'one'));
  await assert.rejects(file.flush(), /disk full/);
  file.append(reply('second', 'two'));
  await file.flush();
  const reopened = new ProviderTranscriptFile('chat', () => ({}) as SessionSummary);
  reopened.append(reply('third', 'three'));
  await reopened.flush();

  assert.deepEqual(await savedTexts(file), ['two', 'three']);
});

test("Bot's in-place answer is shown and stored only once handed over", async (t) => {
  const { file } = transcriptFile(t);
  const { timeline, emitted } = createSessionTimelineHarness({ liveAppSessionIds: ['chat'] });
  timeline.useTranscript('chat', file);

  const landed = botAnswerDeliveryId(3);
  assert.equal(await timeline.recordAnswer('chat', 'Squash.', landed, () => true), true);
  const missed = botAnswerDeliveryId(3);
  assert.equal(await timeline.recordAnswer('chat', 'Merge.', missed, () => false), false);

  const rows = emitted.flatMap((event) =>
    event.type === 'event.appended' && event.event.deliveryId ? [event.event] : [],
  );
  assert.deepEqual(
    rows.map(({ deliveryId }) => deliveryId),
    [landed],
  );
  assert.deepEqual(rows[0].answeredBy, { kind: 'bot', homeGeneration: 3 });
  assert.equal(rows[0].steered, true, 'an answer stays inside the turn that asked');
  const stored = await file.read();
  assert.equal(reconcileDeliveryFromJsonl(stored, landed), 'delivered');
  assert.equal(reconcileDeliveryFromJsonl(stored, missed), 'not-delivered');
});
