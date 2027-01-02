import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it } from 'node:test';
import { LibraryService } from './LibraryService.js';

const tempDirs: string[] = [];

function createTempService(): { dir: string; service: LibraryService } {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-library-test-'));
  tempDirs.push(dir);
  return { dir, service: new LibraryService(dir) };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('shares workspace memory across every folder of a repository and keeps it out of other workspaces', () => {
  const { dir, service } = createTempService();
  try {
    const repo = join(dir, 'repo');
    const nested = join(repo, 'packages', 'app');
    const other = join(dir, 'other');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(nested, { recursive: true });
    mkdirSync(join(other, '.git'), { recursive: true });

    service.memory.remember({
      scope: 'workspace',
      kind: 'rule',
      text: 'Run the focused sidecar suite with tsx before pushing.',
      workspaceKey: nested,
      sourceKind: 'agent',
    });

    assert.equal(service.memory.search({ query: 'sidecar', workspaceKey: repo }).length, 1);
    assert.equal(service.memory.search({ query: 'sidecar', workspaceKey: other }).length, 0);
    assert.ok(service.previewHeader({ workspaceKey: repo }).text.includes('focused sidecar suite'));
    assert.ok(!service.previewHeader({ workspaceKey: other }).text.includes('focused sidecar'));
  } finally {
    service.close();
  }
});

it('imports discovered memory files idempotently and joins hard-wrapped rules', () => {
  const { dir, service } = createTempService();
  const prev = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = dir;
  process.env.CODEX_HOME = join(dir, '.codex');
  try {
    const memoryDir = join(dir, '.codex');
    mkdirSync(memoryDir, { recursive: true });
    const notesPath = join(memoryDir, 'AGENTS.md');
    writeFileSync(
      notesPath,
      [
        '# Coding rules',
        '- Prefer low-complexity code that is easy to read, debug, and modify.',
        '  Do not overengineer or add dependencies unless it clearly improves the outcome.',
        '- Never silence TypeScript errors with broad casts.',
      ].join('\n'),
      'utf8',
    );
    assert.ok(service.scanImportSources().sources.some((s) => s.path === notesPath));
    assert.deepEqual(service.runLocalImport([notesPath]), {
      importedCount: 2,
      skippedDuplicateCount: 0,
      replacedCount: 0,
    });
    const active = service.memory.list('active');
    assert.equal(active.length, 2);
    assert.ok(active.some((m) => m.text.includes('Do not overengineer')));
    assert.deepEqual(service.runLocalImport([notesPath]), {
      importedCount: 0,
      skippedDuplicateCount: 2,
      replacedCount: 0,
    });
  } finally {
    service.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

it('keeps compatible rules active when saving without replacesId', () => {
  const { service } = createTempService();
  try {
    const rule = { scope: 'team', projectId: 'A', kind: 'rule', sourceKind: 'user' } as const;
    const first = service.memory.remember({
      ...rule,
      text: 'Always run payment tests before merging.',
    });
    const second = service.memory.remember({
      ...rule,
      text: 'Never use production credentials in payment tests.',
    });

    assert.equal(second.replaced, undefined);
    assert.equal(service.memory.get(first.entry.id)?.status, 'active');
    assert.equal(service.memory.get(second.entry.id)?.status, 'active');
    const hits = service.memory.search({ projectId: 'A', query: 'payment' });
    assert.deepEqual(
      new Set(hits.map((hit) => hit.id)),
      new Set([first.entry.id, second.entry.id]),
    );
  } finally {
    service.close();
  }
});

it("keeps a teammate's memory to that teammate", () => {
  const { dir, service } = createTempService();
  try {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const line = {
      scope: 'workspace',
      kind: 'rule',
      text: 'Check the login page in Safari first.',
      topics: ['login'],
      workspaceKey: repo,
      sourceKind: 'agent',
    } as const;
    const { memory } = service;
    const shared = memory.remember(line).entry;
    const { entry: first, duplicate } = memory.remember({ ...line, teammateId: 'qa' });
    assert.equal(duplicate, false);
    memory.revise({
      id: first.id,
      text: 'Check the login page in Firefox first.',
      reason: 'The user changed it.',
      sourceLabel: 'QA',
    });

    const seen = [
      ...memory.list('active'),
      ...memory.list('retired'),
      ...memory.listForSnapshot(50),
      ...memory.searchForUi({ includeRetired: true }),
      ...memory.searchForUi({ query: 'login', includeRetired: true }),
      ...memory.search({ query: 'login', everywhere: true, personal: true, reason: 'test' }),
    ];
    assert.deepEqual([...new Set(seen.map(({ id }) => id))], [shared.id]);
    assert.ok(!service.previewHeader({ workspaceKey: repo }).text.includes('Firefox'));

    assert.match(memory.teammateLines('qa', undefined) ?? '', /Firefox/);
    assert.match(memory.teammateLines('qa', repo) ?? '', /Firefox/);
    assert.equal(memory.teammateLines('qa', dir), undefined);
    assert.equal(memory.teammateLines('writer', undefined), undefined);

    memory.deleteGroup({ kind: 'area', scope: 'workspace', workspaceKey: repo });
    assert.deepEqual(
      memory.teammateEntries('qa').map(({ id }) => id),
      [first.id],
    );
    memory.removeTeammate('qa');
    assert.deepEqual(memory.teammateEntries('qa'), []);
  } finally {
    service.close();
  }
});
