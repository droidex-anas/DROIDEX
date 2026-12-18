import assert from 'node:assert/strict';
import test from 'node:test';

import type { ServerEvent, SidebarRequest, SidebarRow } from '@droidex/protocol';

import { SIDEBAR_REQUEST_TIMEOUT_MS, SidebarRequests } from './sidebarRequests.js';

function harness() {
  const requests: SidebarRequest[] = [];
  const window = { open: true };
  const sidebar = new SidebarRequests(
    (event: ServerEvent) => {
      if (event.type === 'sidebar.request') requests.push(event.request);
    },
    () => window.open,
  );
  return { sidebar, requests, window };
}

const row: SidebarRow = {
  appSessionId: 'chat-a',
  title: 'Fix login redirect',
  status: 'approval',
  label: 'Needs approval',
  unread: false,
  permission: { title: 'Run command', detail: 'pnpm test' },
};

test('the first readable answer wins; an answer this build cannot read rejects the request', async () => {
  const { sidebar, requests } = harness();
  const rows = sidebar.rows(['chat-a']);
  const [request] = requests;
  assert.deepEqual(request.query, { kind: 'rows', appSessionIds: ['chat-a'] });

  sidebar.answer({ requestId: 'someone-else', kind: 'rows', rows: [], workspaceFolders: [] });
  sidebar.answer({ requestId: request.requestId, kind: 'rows', rows: [row], workspaceFolders: [] });
  sidebar.answer({ requestId: request.requestId, kind: 'rows', rows: [], workspaceFolders: [] });

  assert.deepEqual(await rows, { rows: [row], hidden: [], workspaceFolders: [] });

  const invalid = sidebar.rows();
  const wrongKind = sidebar.rows();
  const [, second, third] = requests;
  sidebar.answer({
    requestId: second.requestId,
    kind: 'rows',
    rows: [{ ...row, status: 'busy' }],
    workspaceFolders: [],
  });
  sidebar.answer({ requestId: third.requestId, kind: 'invalid', rows: [] });
  await assert.rejects(invalid, /cannot read/);
  await assert.rejects(wrongKind, /cannot read/);
});

test('a silent window fails the request at the timeout, and its late answer is ignored', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const { sidebar, requests } = harness();
  const rows = sidebar.rows();
  const [request] = requests;
  assert.equal(request.expiresAt, 1_000 + SIDEBAR_REQUEST_TIMEOUT_MS);

  t.mock.timers.tick(SIDEBAR_REQUEST_TIMEOUT_MS - 1);
  sidebar.answer({ requestId: 'unknown', kind: 'rows', rows: [], workspaceFolders: [] });
  t.mock.timers.tick(1);
  await assert.rejects(rows, /did not answer/);

  assert.doesNotThrow(() => {
    sidebar.answer({
      requestId: request.requestId,
      kind: 'rows',
      workspaceFolders: [],
      rows: [row],
    });
  });
});

test('with the window closed a request fails at once, without asking', async () => {
  const { sidebar, requests, window } = harness();
  window.open = false;
  await assert.rejects(sidebar.rows(), {
    message:
      "DROIDEX's window is closed, so its chats can't be listed or reached. Ask the user to open it.",
  });
  assert.equal(requests.length, 0);
});

test('waiting requests are bounded, and close rejects them and every later one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sidebar } = harness();
  const waiting = Array.from({ length: 16 }, () => sidebar.rows());
  await assert.rejects(sidebar.rows(), /Too many sidebar requests/);

  sidebar.close();
  for (const request of waiting) await assert.rejects(request, /shutting down/);
  await assert.rejects(sidebar.rows(), /shutting down/);
});
