import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { botAnswerDeliveryId } from '../bot/answeredBy.js';
import { reconcileDeliveryFromJsonl } from '../sessionAutomationDelivery.js';
import { createSessionTimelineHarness } from '../testing/sessionTimelineHarness.js';
import { readFullTranscript } from '../testing/sessionTranscriptSupport.js';
import { buildImportedProviderTranscript } from '../nativeSessionImport.js';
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

function failHalfway(t: TestContext): void {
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
}

test('a write that fails halfway does not break the replies after it', async (t) => {
  const { file } = transcriptFile(t);
  failHalfway(t);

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

/** What each provider writes for a turn: a prompt, a tool call with its result, an answer. */
const NATIVE_SESSIONS = {
  claude: {
    path: (home: string) => join(home, 'projects', '-repo', 'chat.jsonl'),
    turn: (name: string, ts: string) =>
      [
        ['user', name],
        ['assistant', [{ type: 'tool_use', id: `call-${name}`, name: 'Bash', input: {} }]],
        ['user', [{ type: 'tool_result', tool_use_id: `call-${name}`, content: `ran ${name}` }]],
        ['assistant', [{ type: 'text', text: `did ${name}` }]],
      ].map(([role, content], index) => ({
        type: role,
        uuid: `${name}-${String(index)}`,
        timestamp: ts,
        message: { role, content },
      })),
  },
  codex: {
    path: (home: string) => join(home, 'sessions', 'rollout-native.jsonl'),
    turn: (name: string, ts: string) =>
      [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: name }] },
        { type: 'function_call', call_id: `call-${name}`, name: 'Bash', arguments: '{}' },
        { type: 'function_call_output', call_id: `call-${name}`, output: `ran ${name}` },
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: `did ${name}` }],
        },
      ].map((payload) => ({ type: 'response_item', timestamp: ts, payload })),
  },
};

for (const provider of ['claude', 'codex'] as const) {
  const { path: nativePath, turn } = NATIVE_SESSIONS[provider];

  function chat(t: TestContext) {
    const { userData } = transcriptFile(t);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    process.env.CLAUDE_CONFIG_DIR = userData;
    process.env.CODEX_HOME = userData;
    t.after(() => {
      delete process.env.CLAUDE_CONFIG_DIR;
      delete process.env.CODEX_HOME;
    });
    const native = nativePath(userData);
    mkdirSync(dirname(native), { recursive: true });
    const summary = {
      provider,
      appSessionId: 'chat',
      resumeId: provider === 'codex' ? 'native' : undefined,
    };
    const file = new ProviderTranscriptFile('chat', () => summary as SessionSummary);
    const write = (rows: object[]) => {
      appendFileSync(native, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
    };
    return {
      file,
      native,
      outside: (name: string) => {
        t.mock.timers.tick(1000);
        write(turn(name, new Date().toISOString()));
        t.mock.timers.tick(1000);
      },
      // DROIDEX hears the answer before the provider has saved it.
      inside: async (name: string) => {
        const [prompt, ...rest] = turn(name, new Date().toISOString());
        await file.appendPrompt(name);
        write([prompt]);
        void file.append(reply(name, `did ${name}`));
        await file.flush();
        write(rest);
      },
      // A Stop right behind a prompt, before or after the provider has saved it.
      stopped: async (name: string, savedLate = false) => {
        await file.appendPrompt(name);
        t.mock.timers.tick(1000);
        if (savedLate) await file.flush();
        t.mock.timers.tick(1000);
        const files = '\n\n<attached-library-files>\n- a file\n</attached-library-files>';
        write(turn(savedLate ? name + files : name, new Date().toISOString()).slice(0, 1));
        if (!savedLate) await file.flush();
        t.mock.timers.tick(1000);
      },
      crashed: async (name: string) => {
        await file.appendPrompt(name);
        write(turn(name, new Date().toISOString()).slice(0, 1));
        t.mock.timers.tick(1000);
        utimesSync(file.path, new Date(), new Date());
      },
      sync: () => file.appendOutsideTurns(() => true),
    };
  }

  const whole = (name: string) => [name, undefined, `ran ${name}`, `did ${name}`];

  test(`${provider} turns taken outside DROIDEX are added once, in order`, async (t) => {
    const { file, inside, outside, stopped, crashed, sync } = chat(t);
    await inside('one');
    assert.equal(await sync(), false, 'its own turn is not new');
    outside('two');
    outside('three');
    assert.equal(await sync(), true);
    assert.equal(await sync(), false);
    await inside('four');
    outside('five');
    assert.equal(await sync(), true);
    assert.equal(await sync(), false);
    // A Stop right behind a prompt, which the provider saves later, and a crash before it could.
    await file.appendPrompt('six');
    await file.flush();
    outside('six');
    outside('seven');
    assert.equal(await sync(), true);
    await file.appendPrompt('eight');
    outside('nine');
    assert.equal(await sync(), true);
    assert.equal(await sync(), false);
    await stopped('ten');
    outside('ten');
    assert.equal(await sync(), true);
    // Two Stops in a row, each prompt saved after it.
    for (const name of ['eleven', 'twelve']) {
      await stopped(name, true);
      if (name === 'eleven') assert.equal(await sync(), false);
    }
    outside('thirteen');
    assert.equal(await sync(), true);
    // A crash after the provider took the prompt, which was then sent again outside.
    await crashed('fourteen');
    outside('fourteen');
    assert.equal(await sync(), true);
    assert.equal(await sync(), false);

    assert.deepEqual(await savedTexts(file), [
      'one',
      'did one',
      ...whole('two'),
      ...whole('three'),
      'four',
      'did four',
      ...whole('five'),
      ...whole('six'),
      ...whole('seven'),
      'eight',
      ...whole('nine'),
      'ten',
      ...whole('ten'),
      'eleven',
      'twelve',
      ...whole('thirteen'),
      'fourteen',
      ...whole('fourteen'),
    ]);
  });

  test(`a ${provider} chat from before positions were kept takes only turns begun later`, async (t) => {
    const { file, outside, sync } = chat(t);
    outside('one');
    const nativeSessionId = provider === 'codex' ? 'native' : 'chat';
    const { lines } = await buildImportedProviderTranscript({ provider, nativeSessionId });
    mkdirSync(dirname(file.path));
    writeFileSync(file.path, `${lines.join('\n')}\n`);
    utimesSync(file.path, new Date(), new Date());
    outside('two');
    failHalfway(t);
    await assert.rejects(sync(), /disk full/);
    assert.equal(await sync(), true);
    assert.equal(await sync(), false);
    assert.deepEqual(await savedTexts(file), [...whole('one'), ...whole('two')]);
    const rows = (await file.read()).match(/"type":"message","id":"[^"]+"/g);
    assert.equal(new Set(rows).size, 8, 'no row takes the id of another');
  });

  test(`a rewritten ${provider} session file adds nothing, and is followed from there`, async (t) => {
    const { file, native, inside, outside, sync } = chat(t);
    await inside('one');
    writeFileSync(native, '');
    outside('rewritten');
    assert.equal(await sync(), false);
    outside('two');
    assert.equal(await sync(), true);
    assert.deepEqual(await savedTexts(file), ['one', 'did one', ...whole('two')]);
  });
}
