import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkAgentText } from './check-agent-text.mjs';

function makeFixtureRepo(): { parent: string; dir: string } {
  const parent = mkdtempSync(join(tmpdir(), 'droidex-agent-text-'));
  const dir = join(parent, 'repo');
  mkdirSync(join(dir, 'sidecar', 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'design-system', 'components'), { recursive: true });
  mkdirSync(join(dir, '.agent', 'skills', 'demo'), { recursive: true });
  writeFileSync(join(parent, 'outside.md'), '# Outside\n', 'utf8');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --test' } }),
    'utf8',
  );
  writeFileSync(
    join(dir, 'sidecar', 'package.json'),
    JSON.stringify({
      scripts: {
        'build:main':
          'esbuild src/index.ts --outdir=dist --entry-names=sidecar --out-extension:.js=.mjs',
        'build:remote': 'esbuild src/remote/host.ts --outfile=dist/remoteHost.mjs',
      },
    }),
    'utf8',
  );
  return { parent, dir };
}

test('checkAgentText validates declared sidecar dist outputs and catches broken links, paths, scripts, and escapes', () => {
  const { parent, dir } = makeFixtureRepo();
  try {
    writeFileSync(
      join(dir, 'docs', 'architecture.md'),
      [
        '# Architecture',
        '',
        'Bundled entries: `sidecar/dist/sidecar.mjs`, `sidecar/dist/remoteHost.mjs`, `sidecar/dist`, `sidecar/node_modules`.',
        'Undeclared bundle: `sidecar/dist/nonexistent.mjs`.',
        'Anchored missing path: `docs/missing.md#section`.',
        'Escaping inline path: `docs/../../outside.md`.',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(dir, 'docs', 'design-system', 'components', 'Toast.md'),
      [
        'See [missing ref](Toast.reference.md), [valid](../README.md), and [escaped](../../../../outside.md).',
        'Also see [broken ref link][broken-id] and [ok ref link][ok-id].',
        '',
        '[broken-id]: missing-ref.md',
        '[ok-id]: ../README.md',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(dir, 'docs', 'design-system', 'README.md'), '# Design System\n', 'utf8');
    writeFileSync(
      join(dir, '.agent', 'skills', 'demo', 'SKILL.md'),
      'Run `npm run nonexistent-script`, `npm run constructor`, or open `src/missing.ts`.\n',
      'utf8',
    );

    const result = checkAgentText({ root: dir });
    assert.deepEqual(result.failures, [
      '.agent/skills/demo/SKILL.md:1: missing referenced path `src/missing.ts`',
      '.agent/skills/demo/SKILL.md:1: missing root script `nonexistent-script`',
      '.agent/skills/demo/SKILL.md:1: missing root script `constructor`',
      'docs/architecture.md:4: missing referenced path `sidecar/dist/nonexistent.mjs`',
      'docs/architecture.md:5: missing referenced path `docs/missing.md#section`',
      'docs/architecture.md:6: missing referenced path `docs/../../outside.md`',
      'docs/design-system/components/Toast.md:1: broken markdown link `Toast.reference.md`',
      'docs/design-system/components/Toast.md:1: broken markdown link `../../../../outside.md`',
      'docs/design-system/components/Toast.md:4: broken markdown link `missing-ref.md`',
    ]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
