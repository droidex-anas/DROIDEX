import assert from 'node:assert/strict';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { COMPONENTS_JSON, LIBRARY, project } from '../testing/shadcnLibraryFixture.js';
import { kitModes } from './designSystemDocument.js';
import { importProjectDesignSystem } from './designSystemProject.js';
import type { DesignSystem } from './designSystems.js';
import { SAMPLE_KIT } from '../testing/sampleKit.js';
import { libraryExport } from './projectLibraryExport.js';

let stockKit: DesignSystem | undefined;

async function libraryKit(
  t: TestContext,
  changed: Record<string, string> = {},
): Promise<{ root: string; kit: DesignSystem }> {
  const root = await project(t, { ...LIBRARY, ...changed });
  if (Object.keys(changed).length === 0 && stockKit) return { root, kit: stockKit };
  const imported = await importProjectDesignSystem(
    root,
    [{ path: 'components.json', kind: 'shadcn' }],
    { id: 'acme', name: 'Acme' },
  );
  assert.equal(imported.status, 'imported');
  const kit = { ...imported.system, version: 1 };
  if (Object.keys(changed).length === 0) stockKit = kit;
  return { root, kit };
}

const MAIN = `import { Button, Card as Panel } from '@droidex/design-system';
import { Note } from './note';

export default function Hey() {
  return (
    <Panel style={{ color: 'var(--ds-primary)', borderRadius: 'var(--ds-radius)', background: 'var(--ds-danger)' }}>
      <Note />
      <Button className="bg-[var(--ds-accent)]">Go</Button>
    </Panel>
  );
}
`;

const SOURCE = new Map([
  ['main.tsx', MAIN],
  [
    'note.tsx',
    `import { CardTitle } from '@droidex/design-system';\nexport const Note = () => <CardTitle>Hi</CardTitle>;\n`,
  ],
  [
    'note.css',
    '.note { color: var(--ds-fg, black); border-color: var(--ds-border); background: hsl(var(--ds-primary) / 50%); }\n',
  ],
]);

test("an export to the library's project imports its components and reads its tokens", async (t) => {
  const { root, kit } = await libraryKit(t);
  // Only the ui folder has to be as the kit found it, not the cn() helper.
  await rename(join(root, 'lib/utils.ts'), join(root, 'lib/utils.tsx'));
  const exported = await libraryExport(root, kit, SOURCE);
  assert.equal(exported?.status, 'rewritten');
  const files = new Map(exported.files.map(({ path, content }) => [path, String(content)]));
  assert.deepEqual(
    [...files.keys()],
    [
      'src/main.tsx',
      'src/note.tsx',
      'src/note.css',
      'canvas-export/tokens.css',
      'canvas-export/guidance.md',
      'README.md',
    ],
  );

  assert.equal(
    files.get('src/main.tsx'),
    `import { Button } from '@/components/ui/button';
import { Card as Panel } from '@/components/ui/card';
import { Note } from './note';

export default function Hey() {
  return (
    <Panel style={{ color: 'hsl(var(--primary))', borderRadius: 'var(--radius)', background: 'var(--ds-danger)' }}>
      <Note />
      <Button className="bg-[hsl(var(--primary))]">Go</Button>
    </Panel>
  );
}
`,
  );
  assert.match(
    files.get('src/note.tsx') ?? '',
    /^import \{ CardTitle \} from '@\/components\/ui\/card';$/m,
  );
  // Bare channels behind a fallback cannot read as a colour, so that one keeps the kit's token,
  // and the source's own hsl() is not doubled.
  assert.equal(
    files.get('src/note.css'),
    '.note { color: var(--ds-fg, black); border-color: hsl(var(--border)); background: hsl(var(--primary) / 50%); }\n',
  );

  // The tokens the project lacks keep the kit's values.
  const { light, dark } = kitModes(kit.sections);
  const tokensCss = files.get('canvas-export/tokens.css') ?? '';
  assert.match(
    tokensCss,
    new RegExp(`^:root \\{\\n  --ds-danger: ${light['--ds-danger']};\\n  --ds-fg: `),
  );
  assert.match(tokensCss, new RegExp(`\\.dark \\{\\n  --ds-danger: ${dark['--ds-danger']};`));

  const readme = files.get('README.md') ?? '';
  assert.match(
    readme,
    /exported into acme-web to build with\nthe project's own shadcn\/ui components/,
  );
  assert.match(readme, /through the `@\/components\/ui` alias in `components\.json`/);
  assert.match(readme, /^\| `Card` \| `@\/components\/ui\/card` \|$/m);
  assert.match(readme, /^\| `--ds-primary` \| `hsl\(var\(--primary\)\)` \|$/m);
  assert.match(readme, /^\| `--ds-radius` \| `var\(--radius\)` \|$/m);
  assert.match(
    readme,
    /`canvas-export\/tokens\.css` sets\ntheir kit values, light on `:root` and dark on `\.dark`: `--ds-danger`, `--ds-fg`\./,
  );
  assert.doesNotMatch(readme, /design-system\/|npm install/);
});

test('the export copies the kit and says why when the library is not as the kit found it', async (t) => {
  const { root, kit } = await libraryKit(t);
  const reason = async (source = SOURCE) => {
    const exported = await libraryExport(root, kit, source);
    assert.equal(exported?.status, 'copied');
    assert.match(exported.readme, /^## Why the kit is copied$/m);
    return exported.readme;
  };

  const whole = new Map([
    ...SOURCE,
    [
      'main.tsx',
      `import * as Kit from '@droidex/design-system';\nexport default () => <Kit.Button />;\n`,
    ],
  ]);
  // An empty import still runs the kit, so it has nothing to name instead.
  const empty = new Map([...SOURCE, ['main.tsx', `import {} from '@droidex/design-system';\n`]]);
  const reexported = new Map([
    ...SOURCE,
    ['main.tsx', `export { Button } from '@droidex/design-system';\n`],
  ]);
  const [wholeReason, emptyReason, reexportedReason] = await Promise.all([
    reason(whole),
    reason(empty),
    reason(reexported),
  ]);
  assert.match(
    wholeReason,
    /src\/main\.tsx imports from @droidex\/design-system other than values by name\./,
  );
  assert.match(emptyReason, /other than values by name\./);
  assert.match(
    reexportedReason,
    /src\/main\.tsx uses @droidex\/design-system other than in an import\./,
  );

  // Another project with the same component names has its own Card.
  const card = LIBRARY['components/ui/card.tsx'];
  await writeFile(join(root, 'components/ui/card.tsx'), card.replace('rounded-xl', 'rounded-lg'));
  assert.match(
    await reason(),
    /components\/ui\/card\.tsx is not the component the kit copied: it changed since the kit was made, or this is another project\./,
  );
  await rm(join(root, 'components/ui/card.tsx'));
  assert.match(await reason(), /components\/ui\/card\.tsx/);
  await writeFile(join(root, 'components/ui/card.tsx'), card);

  await writeFile(join(root, 'app/globals.css'), ':root {\n  --primary: 0 0% 9%;\n');
  assert.match(await reason(), /app\/globals\.css: /);
  await writeFile(join(root, 'app/globals.css'), LIBRARY['app/globals.css']);

  // The ui alias does not lead to each component.
  const aliases = { ...COMPONENTS_JSON.aliases, ui: '@ui' };
  await writeFile(join(root, 'components.json'), JSON.stringify({ ...COMPONENTS_JSON, aliases }));
  await writeFile(
    join(root, 'tsconfig.json'),
    '{ "compilerOptions": { "paths": { "@/*": ["./*"], "@ui": ["./components/ui"] } } }',
  );
  assert.match(await reason(), /@ui\/button does not lead to components\/ui\/button\.tsx/);
  await rm(join(root, 'components.json'));
  assert.match(await reason(), /components\.json/);

  assert.equal(await libraryExport(root, SAMPLE_KIT, SOURCE), null);
});

test("an export keeps the project's own token spelling and default exports, with every local name", async (t) => {
  const css = LIBRARY['app/globals.css'];
  const { root, kit } = await libraryKit(t, {
    'app/globals.css': css.replace(
      '--radius: 0.5rem;',
      '--radius: 0.5rem;\n    --Brand_500: #123456;',
    ),
    'components/ui/card.tsx': 'export default function Card() {\n  return null;\n}\n',
  });
  const source = new Map([
    ['note.css', '.note { color: var(--ds-brand-500); background: var(--ds-primary); }\n'],
    [
      'main.tsx',
      `import { Card as A, Card as B } from '@droidex/design-system';\nexport default () => <A><B /></A>;\n`,
    ],
  ]);
  const read = async () => {
    const exported = await libraryExport(root, kit, source);
    assert.equal(exported?.status, 'rewritten');
    return exported.files.map(({ content }) => String(content));
  };
  const [note, main] = await read();
  assert.equal(note, '.note { color: var(--Brand_500); background: hsl(var(--primary)); }\n');
  assert.equal(
    main,
    `import { default as A, default as B } from '@/components/ui/card';\nexport default () => <A><B /></A>;\n`,
  );

  // A full colour in light and channels in dark have no single reference, and
  // neither has a property spelled two ways.
  await writeFile(
    join(root, 'app/globals.css'),
    css
      .replace('--primary: 0 0% 9%;', '--primary: #171717;\n    --Brand_500: #123456;')
      .replace('.dark {', '.dark {\n    --brand-500: #654321;'),
  );
  assert.equal(
    (await read())[0],
    '.note { color: var(--ds-brand-500); background: var(--ds-primary); }\n',
  );
});
