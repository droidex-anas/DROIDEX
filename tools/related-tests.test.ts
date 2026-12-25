import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { relatedTests } from './related-tests.mjs';

function repository(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'related-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  for (const [file, code] of Object.entries(files)) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), code);
  }
  return root;
}

test('follows imports, worker files and files a test reads or spawns', (t) => {
  const root = repository(t, {
    'src/button.tsx': '',
    'src/panel.tsx': "import { Button } from './button';",
    'src/panel.test.ts': "import { Panel } from './panel.js';",
    'sidecar/src/worker.ts': '',
    'sidecar/src/pool.ts': "new Worker(new URL('worker.ts', import.meta.url));",
    'sidecar/src/pool.test.ts': "import { Pool } from './pool';",
    'sidecar/src/secret.ts': '',
    'sidecar/src/secret.test.ts': "spawn('node', ['./src/secret.ts']);",
    'electron/main.cjs': '',
    'tools/main.test.ts': "readFileSync('electron/main.cjs');",
  });
  assert.deepEqual(relatedTests(root, ['src/button.tsx']), ['src/panel.test.ts']);
  assert.deepEqual(relatedTests(root, ['sidecar/src/worker.ts']), ['sidecar/src/pool.test.ts']);
  assert.deepEqual(relatedTests(root, ['sidecar/src/secret.ts']), ['sidecar/src/secret.test.ts']);
  assert.deepEqual(relatedTests(root, ['electron/main.cjs']), ['tools/main.test.ts']);
});

test('ignores words, leading-slash paths, and repo paths inside product code', (t) => {
  const root = repository(t, {
    'README.md': '',
    'src/App.tsx': '',
    'src/main.ts': '',
    'src/branch.ts': "const base = 'main';",
    'src/branch.test.ts': "import { base } from './branch';",
    'src/export.ts': "const files = { 'src/App.tsx': '' };",
    'src/export.test.ts': "import { files } from './export'; const url = '/README.md';",
    'sidecar/src/export.ts': "const files = { 'src/App.tsx': '' };",
    'sidecar/src/export.test.ts': "import { files } from './export'; files['src/App.tsx'];",
  });
  assert.deepEqual(relatedTests(root, ['src/App.tsx']), []);
  assert.deepEqual(relatedTests(root, ['src/main.ts']), []);
  assert.deepEqual(relatedTests(root, ['README.md']), []);
});
