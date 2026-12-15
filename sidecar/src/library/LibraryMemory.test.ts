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

it('finds memories for a natural question, not only for every word of it', () => {
  const { service } = createTempService();
  try {
    const { entry: liked } = service.memory.remember({
      scope: 'preference',
      kind: 'rule',
      text: 'I like short, plain commit messages.',
      sourceKind: 'user',
    });
    const { entry: concise } = service.memory.remember({
      scope: 'preference',
      kind: 'rule',
      text: 'Prefer concise replies.',
      sourceKind: 'user',
    });

    // A general question returns every preference, worded with "like" or not.
    const found = service.memory.search({ query: 'What do I like?' });
    assert.deepEqual(found.map((entry) => entry.id).sort(), [liked.id, concise.id].sort());
    assert.deepEqual(
      service.memory.search({ query: 'commit messages' }).map((entry) => entry.id),
      [liked.id],
    );
  } finally {
    service.close();
  }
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
