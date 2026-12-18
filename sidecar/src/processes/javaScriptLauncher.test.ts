import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { wrapJavaScriptLauncher } from './javaScriptLauncher.js';

test('a JavaScript CLI without Node fails instead of running the app as Node', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-js-launcher-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const launcher = join(dir, 'harness.js');
  await writeFile(launcher, 'console.log("harness");\n');

  assert.throws(
    () => wrapJavaScriptLauncher(launcher, ['--version'], { PATH: '' }),
    /needs Node\.js on PATH/,
  );
});
