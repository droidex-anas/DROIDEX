import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { harness } from '../testing/canvasMcpSupport.js';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';

pinScratchProfile();

interface CheckReply {
  ok: boolean;
  code?: string;
  findings?: { file?: string; line?: number; code: string }[];
  notChecked?: string[];
  filesChecked?: number;
  nextOffset?: number;
}

test('design_system_check holds a chat’s app code to the kit its design-system.json names', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'kit-app-check-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  let folder: string | null = null;
  const h = await harness(t, undefined, undefined, () => folder);
  // An ordinary chat's turn: no canvas is attached and nothing was read first.
  h.turns.beginTurn('chat-one', undefined);
  const check = async () => (await h.call('design_system_check', {})) as unknown as CheckReply;

  assert.equal((await check()).code, 'invalid_input');
  folder = project;
  await mkdir(join(project, 'src', 'screens'), { recursive: true });
  await writeFile(
    join(project, 'src', 'main.tsx'),
    "import { Home } from './screens/Home';\n\nexport default function App() {\n  return <Home />;\n}\n",
  );
  await writeFile(
    join(project, 'src', 'screens', 'Home.tsx'),
    "export function Home() {\n  return <h1 style={{ color: '#ff0000' }}>Home</h1>;\n}\n",
  );
  assert.equal((await check()).code, 'invalid_input');
  // Auto, which a canvas export of a design on no kit names, sets no standard.
  const auto = { id: 'auto', version: 1, name: 'Auto', mode: 'light' };
  await writeFile(join(project, 'design-system.json'), JSON.stringify(auto));
  assert.equal((await check()).code, 'invalid_input');

  const manifest = { id: 'droidex', version: 1, name: 'DROIDEX', mode: 'light' };
  await writeFile(join(project, 'design-system.json'), JSON.stringify(manifest));
  const checked = await check();
  assert.equal(checked.ok, true);
  const places = checked.findings?.map(({ file, line, code }) => ({ file, line, code }));
  assert.deepEqual(places, [
    { file: 'src/main.tsx', line: undefined, code: 'design_system_unused' },
    { file: 'src/screens/Home.tsx', line: 2, code: 'design_system_color' },
  ]);

  // A file the check cannot read may be the one that imports the kit.
  await writeFile(join(project, 'src', 'Legacy.tsx'), Buffer.from([0xff, 0xfe]));
  const partial = await check();
  assert.deepEqual(partial.notChecked, ['src/Legacy.tsx']);
  assert.deepEqual(
    partial.findings?.map(({ code }) => code),
    ['design_system_color'],
  );

  // An app past what one check reads is checked in turns, from the offset it gives.
  await mkdir(join(project, 'src', 'many'));
  for (let index = 0; index < 200; index += 1)
    await writeFile(
      join(project, 'src', 'many', `Part${String(index).padStart(3, '0')}.tsx`),
      'export const part = 1;\n',
    );
  const first = await check();
  assert.equal(first.filesChecked, 199); // and Legacy.tsx, which it could not read
  assert.equal(first.nextOffset, 200);
  const rest = (await h.call('design_system_check', { offset: 200 })) as unknown as CheckReply;
  assert.equal(rest.filesChecked, 3);
  assert.equal(rest.nextOffset, undefined);
  assert.deepEqual(
    rest.findings?.map(({ file, code }) => [file, code]),
    [['src/screens/Home.tsx', 'design_system_color']],
  );

  // Only code that uses the kit counts across pages, not a mention of it.
  await rm(join(project, 'src', 'Legacy.tsx'));
  await writeFile(
    join(project, 'src', 'screens', 'Note.tsx'),
    '// Built on @droidex/design-system.\nexport const note = 1;\n',
  );
  assert.equal((await check()).findings?.[0]?.code, 'design_system_unused');
});
