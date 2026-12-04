import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkAgentText } from './check-agent-text.mjs';

function makeFixtureRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-agent-text-'));
  mkdirSync(join(dir, 'sidecar', 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'design-system', 'components'), { recursive: true });
  mkdirSync(join(dir, '.agent', 'skills', 'demo'), { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --test' } }),
    'utf8',
  );
  writeFileSync(
    join(dir, 'sidecar', 'package.json'),
    JSON.stringify({
      scripts: {
        'build:main': 'esbuild src/index.ts --outdir=dist --entry-names=sidecar --out-extension:.js=.mjs',
        'build:remote': 'esbuild src/remote/host.ts --outfile=dist/remoteHost.mjs',
      },
    }),
    'utf8',
  );
  return dir;
}

test('checkAgentText validates declared sidecar dist outputs and catches broken links and paths', () => {
  const dir = makeFixtureRepo();
  try {
    writeFileSync(
      join(dir, 'docs', 'architecture.md'),
      [
        '# Architecture',
        '',
        'Bundled entries: `sidecar/dist/sidecar.mjs`, `sidecar/dist/remoteHost.mjs`, `sidecar/dist`, `sidecar/node_modules`.',
        'Undeclared bundle: `sidecar/dist/nonexistent.mjs`.',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(dir, 'docs', 'design-system', 'components', 'Toast.md'),
      'See [missing ref](Toast.reference.md) and [valid](../README.md).\n',
      'utf8',
    );
    writeFileSync(join(dir, 'docs', 'design-system', 'README.md'), '# Design System\n', 'utf8');
    writeFileSync(
      join(dir, '.agent', 'skills', 'demo', 'SKILL.md'),
      'Run `npm run nonexistent-script` or open `src/missing.ts`.\n',
      'utf8',
    );

    const result = checkAgentText({ root: dir });
    assert.deepEqual(result.failures, [
      '.agent/skills/demo/SKILL.md:1: missing referenced path `src/missing.ts`',
      'docs/architecture.md:4: missing referenced path `sidecar/dist/nonexistent.mjs`',
      'docs/design-system/components/Toast.md:1: broken markdown link `Toast.reference.md`',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
