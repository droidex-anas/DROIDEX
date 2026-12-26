import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import { collect, fixture } from '../../testing/devinProviderFixture.js';
import { launchGuidance, toolGuide, currentToolsNote } from '../../toolGuide.js';
import { copyTold, forgetTold, recordTold, untold } from './acpToldGuidance.js';

const guidanceFor = (...ownedMcpServerNames: string[]) =>
  launchGuidance(toolGuide({ ownedMcpServerNames })) ?? '';

test('a conversation, or a copy of it, is told only the paragraphs that changed', async () => {
  const tools = guidanceFor('droidex-browser');
  await recordTold('opencode', 'source', `Memory: two facts.\n\n${tools}`);
  await copyTold('opencode', 'source', 'copy');
  for (const id of ['source', 'copy']) {
    assert.equal(await untold('opencode', id, `Memory: two facts.\n\n${tools}`, ''), '');
    assert.equal(
      await untold('opencode', id, `Memory: one fact.\n\n${tools}`, ''),
      'Memory: one fact.',
    );
  }
});

test('after a compaction a chat hears its whole guide, or that its last server was switched off', async () => {
  const tools = guidanceFor('droidex-browser');
  await recordTold('devin', 'compacted', tools);
  await forgetTold('devin', 'compacted');
  assert.ok((await untold('devin', 'compacted', tools, '')).endsWith(tools));
  assert.equal(await untold('devin', 'compacted', '', ''), currentToolsNote(false));
  await recordTold('devin', 'compacted', '');
  assert.equal(await untold('devin', 'compacted', '', ''), '');
});

test('a chat hears its tools once, again after a compaction, and when switches take some or all away', async (t) => {
  const h = await fixture(t);
  await writeFile(join(h.cwd, 'persisted-sessions'), 'devin-one\n');
  const both = guidanceFor('droidex-browser', 'droidex-library');
  const open = async (systemPromptAppend: string, resume = true) => {
    const input = { ...h.input, systemPromptAppend };
    const session = resume
      ? await h.provider.resume('devin-one', input)
      : await h.provider.create(input);
    h.sessions.push(session);
    return session;
  };
  const say = async (session: Awaited<ReturnType<typeof open>>, prompt: string) => {
    await collect(session.stream(prompt));
    const sent = (await h.requests()).filter(({ method }) => method === 'session/prompt').at(-1);
    return JSON.stringify(sent?.params?.prompt);
  };
  let session = await open(both, false);
  assert.match(await say(session, 'empty'), /droidex-library/);
  assert.doesNotMatch(await say(session, 'compact'), /droidex-/);
  assert.match(await say(session, 'empty'), /droidex-library/);
  await session.close();

  for (const [guidance, note] of [
    [guidanceFor('droidex-browser'), currentToolsNote(true)],
    ['', currentToolsNote(false)],
  ] as const) {
    session = await open(guidance);
    const heard = await say(session, 'empty');
    assert.ok(heard.includes(note));
    assert.equal(heard.includes('droidex-browser'), guidance !== '');
    assert.doesNotMatch(heard, /droidex-library/);
    assert.doesNotMatch(await say(session, 'empty'), /DROIDEX tools|droidex-/);
    await session.close();
  }
});

test('the guide leaves out a server the harness opened without', async (t) => {
  const h = await fixture(t);
  const inAppMcpServers = ['droidex-browser', 'droidex-library'].map((name) => ({
    name,
    start: () =>
      name === 'droidex-library'
        ? Promise.reject(new Error('Port refused'))
        : Promise.resolve({ type: 'http', name, url: 'http://127.0.0.1:1', headers: [] }),
    close: () => Promise.resolve(),
  })) as unknown as SdkMcpServer[];
  const session = await h.provider.create({
    ...h.input,
    inAppMcpServers,
    systemPromptAppend: guidanceFor('droidex-browser', 'droidex-library'),
  });
  h.sessions.push(session);
  await collect(session.stream('empty'));
  const sent = JSON.stringify(await h.requests());
  assert.match(sent, /- droidex-browser: /);
  assert.doesNotMatch(sent, /droidex-library/);
});
