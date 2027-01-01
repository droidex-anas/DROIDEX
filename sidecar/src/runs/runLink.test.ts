import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { RemoteRuns, type RemoteRunReport } from './runClient.js';
import { createRunHost, type RunHost } from './runHost.js';
import { RUN_METHODS, type LinkedPcs, type RunFollowResponse, type RunMethod } from './runLink.js';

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

describe('sidecar/src/runs remote run orchestration', () => {
  it('starts the same run id once, also after a dropped line', async () => {
    const repo = await makeRepo();
    const hostDir = await makeTempDir('droidex-runlink-host-');
    const clientDir = await makeTempDir('droidex-runlink-client-');
    const countFile = join(hostDir, 'count.txt');
    const host = createRunHost({
      copiesDir: join(hostDir, 'copies'),
      runsDir: join(hostDir, 'runs'),
    });
    hosts.push(host);

    let startCalls = 0;
    let droppedStartReply = false;
    let droppedFollowOnce = false;
    let capturedStartInput: Record<string, unknown> | undefined;

    const pcs: LinkedPcs = {
      hasPcs: () => true,
      list: () =>
        Promise.resolve([{ id: 'pc-desktop', name: 'Desktop', kind: 'computer', online: true }]),
      async call(_pcId, method, input, signal) {
        const handler = host.handlers[method as RunMethod];
        if (!handler) throw new Error(`Unknown method ${method}`);
        if (method === RUN_METHODS.start) {
          startCalls += 1;
          capturedStartInput = input as Record<string, unknown>;
          const res = await handler(input, signal ?? new AbortController().signal, 'pc-laptop');
          if (!droppedStartReply) {
            droppedStartReply = true;
            throw new Error('link dropped after host accepted run.start');
          }
          return res;
        }
        if (method === RUN_METHODS.follow && !droppedFollowOnce) {
          droppedFollowOnce = true;
          throw new Error('link dropped during run.follow');
        }
        return handler(input, signal ?? new AbortController().signal, 'pc-laptop');
      },
    };

    const client = new RemoteRuns({ pcs, dataDir: clientDir, retryBaseMs: 25, waitMs: 15_000 });
    const command = `"${process.execPath}" -e 'const fs=require("fs"); const p=${JSON.stringify(countFile)}; const n=(fs.existsSync(p)?Number(fs.readFileSync(p,"utf8")):0)+1; fs.writeFileSync(p,String(n)); console.log("RUN="+n)'`;
    const result = await client.start('sess-1', { command }, repo);

    assert.equal(result.status, 'finished');
    assert.equal(result.exitCode, 0);
    assert.match(result.tail, /RUN=1/);
    assert.equal(startCalls, 2);
    assert.equal(await readFile(countFile, 'utf8'), '1');

    // Replaying the exact same runId again returns the finished record without re-running.
    assert.ok(capturedStartInput);
    const replay = (await host.handlers[RUN_METHODS.start](
      capturedStartInput,
      new AbortController().signal,
      'pc-laptop',
    )) as { status: string };
    assert.equal(replay.status, 'finished');
    assert.equal(await readFile(countFile, 'utf8'), '1');

    // Reusing the same runId with different parameters is rejected.
    await assert.rejects(
      host.handlers[RUN_METHODS.start](
        { ...capturedStartInput, command: 'echo different' },
        new AbortController().signal,
        'pc-laptop',
      ),
      /different parameters/,
    );
    client.close();
  });

  it('leaves nothing running when a turn stops', async () => {
    const repo = await makeRepo();
    const hostDir = await makeTempDir('droidex-runlink-stop-host-');
    const clientDir = await makeTempDir('droidex-runlink-stop-client-');
    const queuedMarker = join(hostDir, 'queued-ran.txt');
    const host = createRunHost({
      copiesDir: join(hostDir, 'copies'),
      runsDir: join(hostDir, 'runs'),
    });
    hosts.push(host);

    let resolveReady!: (pids: [number, number]) => void;
    const ready = new Promise<[number, number]>((r) => {
      resolveReady = r;
    });
    let seen = '';

    const pcs: LinkedPcs = {
      hasPcs: () => true,
      list: () =>
        Promise.resolve([{ id: 'pc-desktop', name: 'Desktop', kind: 'computer', online: true }]),
      async call(_pcId, method, input, signal) {
        const handler = host.handlers[method as RunMethod];
        if (!handler) throw new Error(`Unknown method ${method}`);
        const res = await handler(input, signal ?? new AbortController().signal, 'pc-laptop');
        if (method === RUN_METHODS.follow) {
          const chunk = (res as RunFollowResponse).data;
          if (chunk) {
            seen += Buffer.from(chunk, 'base64').toString('utf8');
            const m = /READY:(\d+):(\d+)/.exec(seen);
            if (m) resolveReady([Number(m[1]), Number(m[2])]);
          }
        }
        return res;
      },
    };

    const lateReports: RemoteRunReport[] = [];
    const client = new RemoteRuns({
      pcs,
      dataDir: clientDir,
      waitMs: 500,
      retryBaseMs: 25,
      onResult: (report) => lateReports.push(report),
    });

    const longCmd = `"${process.execPath}" -e 'const cp=require("child_process"); const c=cp.spawn(process.execPath,["-e","setInterval(()=>{},60000)"]); console.log("READY:"+process.pid+":"+c.pid); setInterval(()=>{},60000)'`;
    const queuedCmd = `"${process.execPath}" -e 'require("fs").writeFileSync(${JSON.stringify(queuedMarker)}, "ran")'`;

    const first = await client.start('sess-stop', { command: longCmd }, repo);
    assert.equal(first.status, 'running');
    const pids = await ready;

    const second = await client.start('sess-stop', { command: queuedCmd }, repo);
    assert.equal(second.status, 'running');
    assert.equal(host.activeRunIds().length, 2);

    await client.stopForSession('sess-stop');
    assert.deepEqual(host.activeRunIds(), []);

    for (const pid of pids) {
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    }
    assert.equal(existsSync(queuedMarker), false);
    assert.equal(lateReports.length, 0);
    assert.deepEqual(JSON.parse(await readFile(join(clientDir, 'active-runs.json'), 'utf8')), []);
    client.close();
  });
});
