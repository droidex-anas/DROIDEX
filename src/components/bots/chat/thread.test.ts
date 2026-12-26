import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArtifactRecord, BotActivityRow, TranscriptEvent } from '@droidex/protocol';
import { makeActivityRow } from '../../../features/bot/client.test-fixtures';
import { appSteps } from './doing';
import { standingOf } from './jobs';
import { readMessage, wordsOf, writeMessage } from './thread';

const writing = (text: string): TranscriptEvent => ({
  id: 'live',
  appSessionId: 'home-1',
  sourceSessionId: 'home-1',
  role: 'primary',
  ts: 1,
  kind: 'text',
  text,
});
test('a job under way counts as working only while an agent is on it', () => {
  const standing = (patch: Partial<BotActivityRow>) =>
    standingOf(makeActivityRow({ status: 'running', ...patch }));
  assert.equal(standing({ working: true }), 'running');
  assert.equal(standing({}), 'waiting');
  assert.equal(standing({ status: 'verified' }), 'done');
});

test('its steps in an app come with their results, and nothing else does', () => {
  const step = (patch: Partial<TranscriptEvent>) => ({ ...writing(''), ...patch });
  const click = { action: 'click', app: 'TextEdit' };
  const rows = [
    step({ id: 'apps', kind: 'tool_call', toolName: 'computer_use', toolArgs: { action: 'apps' } }),
    step({ id: 'bash', kind: 'tool_call', toolName: 'Bash', toolUseId: 'u1' }),
    step({
      id: 'click',
      kind: 'tool_call',
      toolName: 'computer_use',
      toolUseId: 'u2',
      toolArgs: click,
    }),
    step({ id: 'ran', kind: 'tool_result', toolUseId: 'u1' }),
    step({ id: 'clicked', kind: 'tool_result', toolUseId: 'u2' }),
  ];
  assert.deepEqual(
    appSteps(rows).map(({ id }) => id),
    ['click', 'clicked'],
  );
});

test('a message carries what it answers and what came along, and reads back apart from them', () => {
  const files = ['/Users/you/Desktop/two builds.png', '/tmp/notes.pdf'];
  const artifact = {
    id: 'a1',
    kind: 'doc',
    title: 'The "auth" <plan>',
    currentVersion: 2,
    ext: '.md',
    previewText: '',
  } as ArtifactRecord;
  const log = '09:41 build ok\n\n[notes](/tmp/other.pdf)\n09:42 signed';
  const pasted = [{ id: 'p1', text: log }];
  const library = [{ artifact, path: '/lib/objects/4f' }];
  const everything = { text: 'Ship it', pasted, files, library };
  assert.deepEqual(
    readMessage(writeMessage(everything, 'Two builds\nare [green](droidex:job/c_1).')),
    {
      quote: 'Two builds are green.',
      text: 'Ship it',
      pasted: [log],
      files,
      library: [{ id: 'a1', kind: 'doc', title: "The 'auth' ‹plan›", version: 'v2', excerpt: '' }],
    },
  );
  assert.match(
    writeMessage(everything, 'Delete the *.log files in src/**'),
    /^> Delete the \*\.log files in src\/\*\*\n/,
    'it gets your words as they are',
  );
  assert.match(writeMessage(everything), /path="\/lib\/objects\/4f"/);
  const cutShort = writeMessage({ ...everything, files: [] }).slice(0, -9);
  assert.equal(wordsOf(cutShort), 'Ship it');
  const cutInPaste = writeMessage({ ...everything, text: '' }).slice(0, 40);
  assert.equal(wordsOf(cutInPaste), 'Pasted text');
  const wordless = writeMessage({ ...everything, text: '', pasted: [] });
  assert.equal(readMessage(wordless).text, '');
  assert.equal(
    readMessage(writeMessage({ text: 'Yes', pasted: [], files: [], library: [] }, wordless)).quote,
    '3 files',
  );
  assert.deepEqual(readMessage('About "Fix the auth test" (c_1): use tabs'), {
    quote: 'Fix the auth test',
    text: 'use tabs',
    pasted: [],
    files: [],
    library: [],
  });
});
