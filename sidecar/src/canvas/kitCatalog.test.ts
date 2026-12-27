import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import { stopCanvasRuntime } from './canvasRuntime.js';
import { starterKit } from './designSystemImport.js';
import {
  catalogFile,
  entryFailure,
  KIT_CATALOG_FILE,
  kitFailureSchema,
  type CatalogEntry,
} from './kitCatalog.js';
import { KitPreviews } from './kitPreviews.js';

pinScratchProfile();
after(() => stopCanvasRuntime());

const previews = new KitPreviews();
after(() => previews.close());

function entry(name: string, jsx: string, uses = ['Button']): CatalogEntry {
  return { name, module: 'index.tsx', uses, icons: [], jsx, note: null };
}

function starterWith(catalog: string) {
  const kit = starterKit();
  return { ...kit, files: { ...kit.files, [KIT_CATALOG_FILE]: catalog } };
}

test('a catalog failure is told as the entry whose lines it is on, and an unexported name as that entry', async () => {
  const built = await previews.checkCatalog(
    starterWith(
      catalogFile([
        entry('Button', '<Button>Go</Button>'),
        entry('Broken', '<div>\n  <Missing />\n</div>'),
        entry('Badge', '<Badge>New</Badge>', ['Badge']),
      ]),
    ),
  );
  assert.deepEqual(
    built.map(({ entry: name, diagnostic }) => [name, diagnostic.file]),
    [['Broken', KIT_CATALOG_FILE]],
  );
  assert.match(built[0].diagnostic.message, /^catalog\.json, Broken: .*Missing/);
  // The label goes on after the compiler bounds its message, and must keep the reply valid.
  const long = entryFailure('Broken', { code: 'invalid_input', message: 'x'.repeat(2048) });
  assert.ok(kitFailureSchema.safeParse(long).success);

  // Entry is also what the check once named each entry's own component.
  const names = ['Table', 'Entry'];
  const unexported = await previews.checkCatalog(
    starterWith(catalogFile(names.map((name) => entry(name, `<${name} />`, [name])))),
  );
  assert.deepEqual(
    unexported,
    names.map((name) => ({
      entry: name,
      diagnostic: {
        code: 'invalid_input',
        message: `catalog.json, ${name}: ${name} is not exported by the kit. Use a name its index.tsx exports.`,
        file: KIT_CATALOG_FILE,
      },
    })),
  );
});

test('an entry stands alone, one JSX element naming only its own uses, icons and bindings, or it is refused by name', async () => {
  const fitting = [
    entry('Button', '<Button>Go</Button>'),
    entry('List', "<ul>{['a', 'b'].map((item) => <li key={item}>{item}</li>)}</ul>", []),
    { ...entry('Add', '<Button>\n  <PlusIcon /> Add\n</Button>'), icons: ['PlusIcon'] },
  ];
  assert.deepEqual(await previews.checkCatalog(starterWith(catalogFile(fitting))), []);
  const cases: [string, string[], RegExp][] = [
    ['<div />\n)}\n<span>injected</span>\n{(null', [], /\(jsx line 2\)/],
    [
      '<div />\n)}\n</>\n);\n}\nimport { useState } from "react";\nexport const injected = 42;\nfunction Tail() {return (<>\n{(null',
      [],
      /\(jsx line 2\)/,
    ],
    ['<div />; <span />', [], /must be one JSX element or fragment/],
    ['<div />, <span />', [], /must be one JSX element or fragment/],
    ['<div /> /* open', [], /\(jsx line 1\)/],
    ['<div>\r\r\r\r<Missing />\r</div>', [], /Missing is not in its uses or icons/],
    ['<Button />', [], /Button is not in its uses or icons/],
    ['<div>{window.location.href}</div>', [], /window is not in its uses or icons/],
    ['<div>{`hello ${unknownValue}`}</div>', [], /unknownValue is not in its uses or icons/],
    ["<div>{void import('react')}</div>", [], /cannot load a module/],
    ['<div>{this.missing}</div>', [], /cannot use this or new\.target/],
    ['<div />', ['Button'], /Button is in its uses, but its jsx does not use it/],
  ];
  // One catalog, so an entry that closes its own wrapper could reach the ones around it.
  const bad = cases.map(([jsx, uses], index) => entry(`Bad ${String(index)}`, jsx, uses));
  const failures = await previews.checkCatalog(starterWith(catalogFile([...fitting, ...bad])));
  assert.deepEqual(
    failures.map(({ entry: name }) => name),
    bad.map(({ name }) => name),
  );
  for (const [index, [jsx, , message]] of cases.entries()) {
    const told = failures[index].diagnostic.message;
    assert.ok(told.startsWith(`catalog.json, Bad ${String(index)}: `), jsx);
    assert.match(told, message, jsx);
  }
});

test("the kit's built exports decide what an entry may use, and a missing name is every entry's that names it", async () => {
  const kit = starterKit();
  const files = {
    ...kit.files,
    'index.tsx': `${kit.files['index.tsx']}
export * from './parts';
  export function Indented() {
    return <div />;
  }
export const Bar = () => null, Foo = () => null;
`,
    'parts.tsx': 'export function Part() {\n  return <div />;\n}\n',
  };
  const exported = ['Part', 'Indented', 'Foo'].map((name) => entry(name, `<${name} />`, [name]));
  assert.deepEqual(
    await previews.checkCatalog({
      ...kit,
      files: { ...files, [KIT_CATALOG_FILE]: catalogFile(exported) },
    }),
    [],
  );

  const missingIcon = (name: string) => ({
    ...entry(name, '<NoSuchIcon />', []),
    icons: ['NoSuchIcon'],
  });
  const failures = await previews.checkCatalog(
    starterWith(
      catalogFile([missingIcon('First'), entry('Button', '<Button />'), missingIcon('Second')]),
    ),
  );
  assert.deepEqual(
    failures.map(({ entry: name, diagnostic }) => [name, diagnostic.message]),
    [
      ['First', 'catalog.json, First: lucide-react has no icon NoSuchIcon.'],
      ['Second', 'catalog.json, Second: lucide-react has no icon NoSuchIcon.'],
    ],
  );
});
