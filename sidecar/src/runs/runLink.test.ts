import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter, on } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, watch, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { RemoteRuns } from './runClient.js';
import { createRunHost, type RunHost } from './runHost.js';
import type { LinkedPcs, RunMethod, RunState } from './runLink.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];
const hosts: RunHost[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function makeRepo(): Promise<string> {
  const repo = await makeTempDir('droidex-runlink-repo-');
  const git = (args: string[]) =>
    execFileAsync('git', ['-C', repo, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });
  await git(['init', '-q', '-b', 'main']);
  await writeFile(join(repo, 'app.txt'), 'hello\n');
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'initial']);
  return repo;
}

afterEach(async () => {
  while (hosts.length) await hosts.pop()?.close();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const node = (script: string) => `"${process.execPath}" -e '${script}'`;

/** A PC that is linked with a host in this process. `onAnswer` may lose an answer. */
function linkTo(
  host: () => RunHost,
  onAnswer: (method: RunMethod, answer: unknown, input: unknown) => void,
): LinkedPcs {
  return {
    hasPcs: () => true,
    list: () =>
      Promise.resolve([{ id: 'pc-desktop', name: 'Desktop', kind: 'computer', online: true }]),
    async call(_pcId, method, input, signal = new AbortController().signal) {
      signal.throwIfAborted();
      const answer = await host().handlers[method](input, signal, 'pc-laptop', true);
      onAnswer(method, answer, input);
      return answer;
    },
  };
}

async function makeHost(): Promise<{ dir: string; open: () => RunHost }> {
  const dir = await makeTempDir('droidex-runlink-host-');
  const open = () => {
    const host = createRunHost({ copiesDir: join(dir, 'copies'), runsDir: join(dir, 'runs') });
    hosts.push(host);
    return host;
  };
  return { dir, open };
}

describe('sidecar/src/runs remote run orchestration', () => {
  it('starts one run once, also when the answer is lost and the other PC restarts', async () => {
    const repo = await makeRepo();
    const { dir, open } = await makeHost();
    const countFile = join(dir, 'count.txt');
    let host = open();
    let sent: unknown;
    const pcs = linkTo(
      () => host,
      (method, _answer, input) => {
        if (method !== 'run.start') return;
        assert.equal(sent, undefined, 'The client asks before it starts a run again.');
        sent = input;
        throw new Error('The line was lost.');
      },
    );
    const client = new RemoteRuns({
      pcs,
      dataDir: await makeTempDir('droidex-runlink-client-'),
      folderOf: () => repo,
      onResult: () => assert.fail('The tool call was still waiting.'),
    });
    const command = node(`require("fs").appendFileSync(${JSON.stringify(countFile)}, "x")`);
    const result = await client.start('sess-1', { command });
    assert.equal(result.status, 'finished');

    await host.close();
    host = open();
    const signal = new AbortController().signal;
    const again = await host.handlers['run.start'](sent, signal, 'pc-laptop', true);
    assert.deepEqual(again, { status: 'finished' });
    // Another PC that knows the run's id learns nothing about it.
    const stranger = await host.handlers['run.follow'](
      { runId: result.runId, offset: 0 },
      signal,
      'pc-other',
      true,
    );
    assert.deepEqual(stranger, { status: 'not found', data: '' });
    assert.equal(await readFile(countFile, 'utf8'), 'x');
    client.close();

    // A PC that is removed while its start is still being saved leaves nothing running.
    const runId = 'removed-meanwhile';
    const late = { ...(sent as object), runId, bundleBytes: 0 };
    const starting = host.handlers['run.start'](late, signal, 'pc-laptop', true);
    await host.endRunsOf('pc-laptop');
    await starting;
    const left = await host.handlers['run.follow']({ runId, offset: 0 }, signal, 'pc-laptop', true);
    assert.equal((left as RunState).status, 'stopped');
  });

  it('ends the command with its children, and a queued one, when the chat stops', async () => {
    const repo = await makeRepo();
    const { dir, open } = await makeHost();
    const queuedMarker = join(dir, 'queued-ran.txt');
    const pidsFile = join(dir, 'pids.json');
    const host = open();
    const stops = new EventEmitter();
    const pcs = linkTo(
      () => host,
      (method, answer) => {
        if (method === 'run.stop') stops.emit('confirmed', answer);
      },
    );
    const dataDir = await makeTempDir('droidex-runlink-client-');
    const reported: string[] = [];
    const client = new RemoteRuns({
      pcs,
      dataDir,
      waitMs: 500,
      folderOf: () => repo,
      onResult: (_chat, { status }) => reported.push(status) > 0,
    });
    const long = node(
      `const child = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"]); const fs = require("fs"); fs.writeFileSync("pids", JSON.stringify([process.pid, child.pid])); fs.renameSync("pids", ${JSON.stringify(pidsFile)}); setInterval(() => {}, 60000)`,
    );
    const queued = node(`require("fs").writeFileSync(${JSON.stringify(queuedMarker)}, "ran")`);
    const started = (async () => {
      for await (const { filename } of watch(dir)) if (filename === 'pids.json') return;
    })();
    assert.equal((await client.start('sess-1', { command: long })).status, 'running');
    await started;
    assert.equal((await client.start('sess-1', { command: queued })).status, 'running');

    const confirmed = on(stops, 'confirmed');
    await client.stopForSession('sess-1');
    await confirmed.next();
    await confirmed.next();

    for (const pid of JSON.parse(await readFile(pidsFile, 'utf8')) as number[])
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(queuedMarker), false);
    assert.deepEqual(reported, ['stopped', 'stopped']);
    client.close();
  });
});
