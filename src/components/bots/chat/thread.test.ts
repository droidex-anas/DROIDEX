import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArtifactRecord } from '@droidex/protocol';
import { readMessage, wordsOf, writeMessage } from './thread';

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
  const everything = { text: 'Ship it', files, library: [{ artifact, path: '/lib/objects/4f' }] };
  assert.deepEqual(
    readMessage(writeMessage(everything, 'Two builds\nare [green](droidex:job/c_1).')),
    {
      quote: 'Two builds are green.',
      text: 'Ship it',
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
  const wordless = writeMessage({ ...everything, text: '' });
  assert.equal(readMessage(wordless).text, '');
  assert.equal(
    readMessage(writeMessage({ text: 'Yes', files: [], library: [] }, wordless)).quote,
    '3 files',
  );
  assert.deepEqual(readMessage('About "Fix the auth test" (c_1): use tabs'), {
    quote: 'Fix the auth test',
    text: 'use tabs',
    files: [],
    library: [],
  });
});
