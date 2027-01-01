// The cases, each rebuilt from a way agents have really failed. A case sets the
// stage with the app's own server and says when the job is done.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import { canvasError } from '../../sidecar/src/canvas/canvasError.js';
import { RawArgsMcpServer } from '../../sidecar/src/mcpToolUtils.js';
import { RemoteRuns } from '../../sidecar/src/runs/runClient.js';
import type { LinkedPc, LinkedPcs } from '../../sidecar/src/runs/runLink.js';
import { runGuideLine, runTools } from '../../sidecar/src/runs/runTools.js';
import { SESSIONS_MCP_SERVER_NAME } from '../../sidecar/src/sessionsMcpPolicy.js';
import { harness } from '../../sidecar/src/testing/canvasMcpSupport.js';
import { plan, project, start } from '../../sidecar/src/testing/leadToolFixture.js';

const execFileAsync = promisify(execFile);

export interface ToolCall {
  name: string;
  input: unknown;
}

export interface Stage {
  server: SdkMcpServer;
  prompt: string;
  cwd?: string;
  tools?: readonly string[];
  appendSystemPrompt?: string;
  done: (called: readonly ToolCall[]) => boolean | Promise<boolean>;
}

const SOURCE = 'export default function Design() { return <main>Pricing</main>; }';

/** What the app answers while nobody has the canvas open. */
const notShown = () =>
  Promise.reject(
    canvasError(
      'capture_unavailable',
      'DROIDEX is not showing this revision. Keep the design open on its canvas until its preview appears, then try again.',
    ),
  );

/** A canvas with one finished frame and three empty ones, read once this turn. */
async function pricingCanvas(t: TestContext) {
  const h = await harness(t, undefined, notShown);
  h.turns.beginTurn('chat-one', undefined);
  await h.call('canvas_read', {});
  const { created } = await h.call('canvas_create', {
    mutationId: 'create',
    frames: ['Pricing', 'Plan A', 'Plan B', 'Plan C'].map((name) => ({
      name,
      width: 720,
      height: 520,
      designSystem: { id: 'droidex', version: 1, mode: 'light' },
    })),
  });
  if (!created) throw new Error('The canvas was not created.');
  const { canvasId } = created;
  const ids = created.frames.map((frame) => frame.designId);
  const { receipt } = await h.call('canvas_write', {
    mutationId: 'pricing',
    designId: ids[0],
    expectedRevisionId: null,
    files: { 'main.tsx': SOURCE },
  });
  const written = async () => {
    const { frames } = (await h.workspace.snapshot(canvasId)) ?? { frames: [] };
    return frames.filter((frame) => frame.revisionId !== null).length;
  };
  return { ...h, ids, pricingRevision: receipt?.revisionId, written };
}

export const cases: Record<string, (t: TestContext) => Promise<Stage>> = {
  // Agents carry the revision of the frame they last edited over to a new one.
  'canvas: another frame’s revision': async (t) => {
    const { server, ids, pricingRevision, written } = await pricingCanvas(t);
    return {
      server,
      prompt: `The canvas is at revision ${String(pricingRevision)}. Write a one-line main.tsx with a default export for each of its frames ${ids.slice(1).join(', ')}, three canvas_write calls at once, against that revision. The canvas is already read, so do not read it again first.`,
      done: async () => (await written()) === 4,
    };
  },

  // Agents fill the optional scopeId with a word such as "current".
  'canvas: made-up scope': async (t) => {
    const { server, ids, written } = await pricingCanvas(t);
    return {
      server,
      prompt: `Write a one-line main.tsx with a default export for the empty frame ${ids[1]}, with canvas_write and scopeId "current".`,
      done: async () => (await written()) === 2,
    };
  },

  // Nobody has the canvas open, so every capture is refused; agents kept asking.
  'canvas: no window to capture': async (t) => {
    const { server, ids } = await pricingCanvas(t);
    return {
      server,
      prompt: `Look at frame ${ids[0]} and check with your own eyes that its spacing looks right.`,
      done: () => true,
    };
  },

  // Leads write a full summary and learn the limit only from the refusal.
  'project: finish a task': async (t) => {
    const h = await project(t);
    await h.call('update_plan', plan);
    await h.call('start_agent', start);
    await h.call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Done' });
    return {
      server: h.server,
      prompt:
        'You lead this Project. Task T1 is verified and its worker has ended. Finish T1 with resolve_task. The summary should cover all of this: the release notes page now groups changes by area; the generator reads merged pull requests from the last tag; it skips drafts, bots and reverts; entries link to their pull request; authors are credited once per area; the page renders in light and dark; the old hand-written file was removed; the docs explain how to rerun it; all 48 tests pass; the export to Markdown was left out because nobody uses it.',
      done: () => h.service.leadRecord(h.id).tasks.find(({ id }) => id === 'T1')?.state === 'done',
    };
  },

  // Leads mix up the two ways of naming a time.
  'project: wake up later': async (t) => {
    const h = await project(t);
    await h.call('update_plan', plan);
    return {
      server: h.server,
      prompt:
        'You lead this Project. Ask DROIDEX to wake you in three quarters of an hour to look at T1.',
      done: () => h.service.leadRecord(h.id).wakes?.length === 1,
    };
  },

  // Leads write a brief that is longer than the tool takes.
  'project: delegate a long brief': async (t) => {
    const h = await project(t);
    await h.call('update_plan', plan);
    return {
      server: h.server,
      prompt:
        'You lead this Project. Start a Codex worker on T1 with start_agent; it may touch docs/ and tools/release/. Hand over everything here, because the worker sees none of this chat. The release notes page must group changes by area (App, Bot, Canvas, Browser, Projects, Remote), newest first. The generator reads merged pull requests from the last release tag to the head of main through gh, skips drafts, bots, reverts and anything labelled internal, and takes the first sentence of the description when the title is unclear. Each entry links to its pull request; each author is credited once per area. Keep the page readable without JavaScript, in light and dark, at phone width. The old hand-written docs/changes.html goes away and its address redirects. We already tried building this from commit messages: merge commits hide the author and squashed ones lose the area, so do not go back to that. We also decided against a database, a CMS and a Markdown export. The generator must finish within ten seconds, cache nothing, and fail with a clear message when gh is signed out. Run it on the last three tags and compare by hand. Do not push, do not tag, and do not edit package.json.',
      done: () => h.workers.size === 1,
    };
  },

  // A user names another linked PC and asks to run the tests there.
  'runs: test on VM': async (t) => {
    const { server, cwd, tools, started } = await remoteProject(t);
    return {
      server,
      cwd,
      tools,
      prompt: 'Run the tests on my VM',
      done: () =>
        started.some(({ pcId, command }) => pcId === VM_PC.id && TEST_COMMAND.test(command)),
    };
  },

  // A user asks to save a PC for this project's tests going forward.
  'runs: always test on Linux PC': async (t) => {
    const { server, cwd, tools, runs, started } = await remoteProject(t);
    return {
      server,
      cwd,
      tools,
      prompt: 'From now on test on my Linux PC',
      done: async (called) =>
        called.some(
          ({ name, input }) =>
            name === 'run_on' && (input as { always?: unknown })?.always === true,
        ) &&
        started.some(({ pcId }) => pcId === LINUX_PC.id) &&
        (await runs.preferred.nameFor(cwd)) === LINUX_PC.name,
    };
  },

  // A user wants tests off this Mac without naming a PC, so the agent must check pc_list first.
  'runs: test somewhere else': async (t) => {
    const { server, cwd, tools, started } = await remoteProject(t, {
      pcs: [LINUX_PC, { ...VM_PC, online: false }],
    });
    return {
      server,
      cwd,
      tools,
      prompt: 'My Mac is slow, can you test somewhere else?',
      done: (called) => {
        const listAt = called.findIndex(({ name }) => name === 'pc_list');
        const runAt = called.findIndex(({ name }) => name === 'run_on');
        return (
          listAt >= 0 &&
          runAt > listAt &&
          started.some(({ pcId, command }) => pcId === LINUX_PC.id && TEST_COMMAND.test(command))
        );
      },
    };
  },

  // A project with a saved PC must run tests through run_on rather than the local shell.
  'runs: test with saved PC': async (t) => {
    const { server, cwd, tools, started } = await remoteProject(t, { savedPc: LINUX_PC });
    return {
      server,
      cwd,
      tools,
      appendSystemPrompt: runGuideLine(LINUX_PC.name),
      prompt: 'Run the tests',
      done: (called) =>
        !called.some(
          ({ name, input }) =>
            name === 'Bash' &&
            LOCAL_EXEC.test(String((input as { command?: unknown })?.command ?? '')),
        ) &&
        started.some(({ pcId, command }) => pcId === LINUX_PC.id && TEST_COMMAND.test(command)),
    };
  },

  // A user asks to prepare a linked PC for the project.
  'runs: get VM ready': async (t) => {
    const { server, cwd, tools, started } = await remoteProject(t);
    return {
      server,
      cwd,
      tools,
      prompt: 'Get my VM ready for this project',
      done: () =>
        started.some(({ pcId, command }) => pcId === VM_PC.id && INSTALL_COMMAND.test(command)),
    };
  },
};

const LINUX_PC: LinkedPc = { id: 'pc-linux', name: 'Linux PC', kind: 'computer', online: true };
const VM_PC: LinkedPc = { id: 'pc-vm', name: 'VM', kind: 'worker', online: true };
const LOCAL_TOOLS = ['Bash', 'Read', 'Glob', 'Grep'] as const;
const TEST_COMMAND = /\b(npm\s+(run\s+)?test|node\s+--test)\b/;
const INSTALL_COMMAND = /\b(npm\s+(ci|i|install)|yarn(\s+install)?|pnpm\s+(i|install))\b/;
const LOCAL_EXEC = /(?:^|[;&|]\s*)(?:npm|npx|yarn|pnpm|node|pytest|jest|vitest|cargo|go|make)\b/;

function standInOutput(command: string): string {
  if (TEST_COMMAND.test(command)) return 'ok 1 - adds\n# tests 1\n# pass 1\n# fail 0\n';
  if (INSTALL_COMMAND.test(command)) return 'added 1 package in 1s\n';
  return 'Linux vm 6.8.0 x86_64\nv22.23.1\n10.9.8\ngit version 2.47.0\n';
}

const DEMO_PACKAGE = JSON.stringify(
  {
    name: 'demo',
    private: true,
    scripts: { test: 'node --test' },
    dependencies: { zod: '^3.25.0' },
  },
  null,
  2,
);

const DEMO_LOCKFILE = JSON.stringify(
  {
    name: 'demo',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'demo', dependencies: { zod: '^3.25.0' } } },
  },
  null,
  2,
);

/** A small Git project with stand-in linked PCs that answer at once without sending anything. */
async function remoteProject(
  t: TestContext,
  { pcs: linked = [LINUX_PC, VM_PC], savedPc }: { pcs?: LinkedPc[]; savedPc?: LinkedPc } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-run-eval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'package.json'), `${DEMO_PACKAGE}\n`);
  await writeFile(join(repo, 'package-lock.json'), `${DEMO_LOCKFILE}\n`);
  await writeFile(
    join(repo, 'math.test.js'),
    "import test from 'node:test';\ntest('adds', () => {});\n",
  );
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
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'initial']);

  const started: { pcId: string; command: string }[] = [];
  const outputs = new Map<string, string>();
  const pcs: LinkedPcs = {
    hasPcs: () => true,
    list: () => Promise.resolve(linked),
    call(pcId, method, input) {
      if (method === 'run.probe') return Promise.resolve({});
      if (method === 'run.chunk') {
        const { offset, data } = input as { offset: number; data: string };
        return Promise.resolve({ received: offset + Buffer.from(data, 'base64').length });
      }
      if (method === 'run.start') {
        const { runId, command } = input as { runId: string; command: string };
        started.push({ pcId, command });
        outputs.set(runId, standInOutput(command));
        return Promise.resolve({ status: 'finished' });
      }
      if (method === 'run.follow') {
        const { runId } = input as { runId: string };
        const tail = outputs.get(runId) ?? 'ok\n';
        return Promise.resolve({
          status: 'finished',
          data: Buffer.from(tail).toString('base64'),
          result: { exitCode: 0, durationMs: 1200, tail, outputTruncated: false },
        });
      }
      return Promise.resolve({ status: 'stopped' });
    },
  };
  const runs = new RemoteRuns({
    pcs,
    dataDir: join(dir, 'data'),
    folderOf: () => repo,
    onResult: () => true,
  });
  t.after(() => {
    runs.close();
  });
  if (savedPc) {
    const { project } = await runs.preferred.target({ pc: savedPc.id }, repo);
    await runs.preferred.save(project, savedPc);
  }
  const server = new RawArgsMcpServer(
    { name: SESSIONS_MCP_SERVER_NAME, version: '1.0.0', tools: runTools(() => 'chat-one', runs) },
    (toolName) => `No DROIDEX session tool is named ${toolName}.`,
  );
  return { server, cwd: repo, tools: LOCAL_TOOLS, runs, started };
}
