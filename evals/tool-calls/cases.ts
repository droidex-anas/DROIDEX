// The cases, each rebuilt from a way agents have really failed. A case sets the
// stage with the app's own server and says when the job is done.

import type { SdkMcpServer } from '@factory/droid-sdk/node';
import type { TestContext } from 'node:test';
import { canvasError } from '../../sidecar/src/canvas/canvasError.js';
import { harness } from '../../sidecar/src/testing/canvasMcpSupport.js';
import { plan, project, start } from '../../sidecar/src/testing/leadToolFixture.js';

export interface Stage {
  server: SdkMcpServer;
  prompt: string;
  done: () => boolean | Promise<boolean>;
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
};
