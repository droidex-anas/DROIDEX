import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import { LIBRARY, project } from '../testing/shadcnLibraryFixture.js';
import { ownedCanvasRuntimeDir, startCanvasRuntime, stopCanvasRuntime } from './canvasRuntime.js';
import { kitPrimitives } from './designSystemBrief.js';
import { importProjectDesignSystem } from './designSystemProject.js';
import { exportDesignSystem } from './designSystemExport.js';
import { saveDesignSystem } from './designSystems.js';
import { buildDesignStylesheet } from './designStylesheet.js';
import { KitPreviews } from './kitPreviews.js';
import { LIBRARY_CATALOG_NOTICE } from './libraryCatalog.js';

pinScratchProfile();
after(() => stopCanvasRuntime());

const previews = new KitPreviews();
after(() => previews.close());

const KIT = { id: 'acme', name: 'Acme' };
const SHADCN = [{ path: 'components.json', kind: 'shadcn' as const }];

test('a shadcn/ui library becomes a kit of its own components, tokens and theme that builds', async (t) => {
  const imported = await importProjectDesignSystem(await project(t, LIBRARY), SHADCN, KIT);
  assert.equal(imported.status, 'imported');
  const { system, diagnostics } = imported;
  assert.deepEqual(kitPrimitives(system), [
    'Button',
    'buttonVariants',
    'Card',
    'CardTitle',
    'Dialog',
    'DialogContent',
  ]);
  const { project: source } = system.provenance as Extract<
    typeof system.provenance,
    { project: unknown }
  >;
  assert.deepEqual(source.files, [
    'components.json',
    'app/globals.css',
    'tailwind.config.ts',
    'tsconfig.json',
    'lib/utils.ts',
  ]);
  assert.equal(source.library?.components.DialogContent, 'components/ui/dialog.tsx');
  assert.equal(source.library?.tokens['--ds-primary'], '--primary');
  assert.equal(source.library?.tokens['--ds-radius'], '--radius');
  assert.deepEqual(source.library?.skipped, [
    {
      file: 'components/ui/notice.tsx',
      reason: 'needs_left_out',
      detail: 'components/ui/sonner.tsx',
    },
    { file: 'components/ui/sonner.tsx', reason: 'unsupported_import', detail: 'next-themes' },
  ]);
  assert.equal(source.library?.skippedCount, 2);

  // Aliases point at the kit's own files, and the server directive is gone.
  const dialog = system.files['components/ui/dialog.tsx'];
  assert.match(dialog, /from "\.\.\/\.\.\/lib\/utils"/);
  assert.match(dialog, /import \{ buttonVariants \} from "\.\/button"/);
  assert.doesNotMatch(dialog, /use client|@\//);
  const theme = JSON.parse(system.files['tailwind.theme.json']) as Record<
    string,
    Record<string, string>
  >;
  assert.equal(theme.colors.primary, 'var(--ds-primary)');
  assert.equal(theme.colors['primary-foreground'], 'var(--ds-primary-foreground)');
  assert.equal(theme.borderRadius.md, 'calc(var(--ds-radius) - 2px)');
  const styles = system.files['styles.css'];
  assert.doesNotMatch(styles, /@tailwind|--primary|:root/);
  assert.match(styles, /@apply border-border/);

  assert.deepEqual(
    diagnostics.map(({ code, file, line }) => `${code} ${file ?? ''}:${String(line ?? '')}`),
    [
      'manual_interpretation_required tailwind.config.ts:25',
      'manual_interpretation_required tailwind.config.ts:',
      'unsupported_import components/ui/sonner.tsx:',
      'unsupported_import components/ui/notice.tsx:',
    ],
  );
  assert.match(diagnostics[0].message, /^theme\.extend\.fontFamily\.sans is computed/);
  assert.match(diagnostics[1].message, /theme\.extend\.keyframes, theme\.extend\.animation/);
  assert.match(diagnostics[2].message, /imports next-themes/);

  assert.deepEqual(await previews.check(system), []);
  assert.equal(startCanvasRuntime(ownedCanvasRuntimeDir), null);
  const built = await buildDesignStylesheet({}, system);
  assert.ok(built.ok);
  assert.match(built.css, /\.bg-primary\s*\{[^}]*var\(--ds-primary\)/);
  assert.match(built.css, /\.rounded-md\s*\{[^}]*calc\(var\(--ds-radius\) - 2px\)/);
});

test('copied rules and components read the kit tokens, even where --border and --ds-border both exist', async (t) => {
  const files = {
    ...LIBRARY,
    'app/globals.css':
      LIBRARY['app/globals.css'].replace(
        '--radius: 0.5rem;',
        `--radius: 0.5rem;
    --ds-border: 0 0% 50%;`,
      ) + '.sample { color: hsl(var(--primary) / 0.5); border-color: hsl(var(--border)); }\n',
    'components/ui/badge.tsx': `export function Badge() {
  return <span className="bg-[hsl(var(--primary)/0.5)]" style={{ outlineColor: "hsl(var(--ds-border))" }} />
}
`,
  };
  const imported = await importProjectDesignSystem(await project(t, files), SHADCN, KIT);
  assert.equal(imported.status, 'imported');
  const { system } = imported;
  assert.equal(imported.kitNames['--border'], '--border');
  assert.equal(imported.kitNames['--ds-border'], '--ds-border');
  assert.match(
    system.files['styles.css'],
    /\.sample \{ color: color-mix\(in srgb, var\(--ds-primary\) 50%, transparent\); border-color: var\(--border\); \}/,
  );
  const badge = system.files['components/ui/badge.tsx'];
  assert.match(badge, /"bg-\[color-mix\(in_srgb,_var\(--ds-primary\)_50%,_transparent\)\]"/);
  assert.match(badge, /outlineColor: "var\(--ds-border\)"/);
  const built = await buildDesignStylesheet({}, system);
  assert.ok(built.ok);
  assert.match(built.css, /color-mix\(in srgb, var\(--ds-primary\) 50%, transparent\)/);
});

test('a library import records each file it leaves out or keeps in part, once and without a host path', async (t) => {
  const files = {
    ...LIBRARY,
    'components/ui/1-up.tsx': 'export default function () {\n  return <div />\n}\n',
    'components/ui/ghost.tsx':
      'import { Missing } from "./missing"\n\nexport function Ghost() {\n  return <Missing />\n}\n',
    'components/ui/charts/bar.tsx': 'export function Bar() {\n  return <div />\n}\n',
    'components/ui/use-toast.ts': 'export function useToast() {}\n',
    'components/ui/date_picker.tsx': 'export function DatePicker() {\n  return <div />\n}\n',
    'components/ui/.DS_Store': '',
    'components/ui/huge.tsx': `// ${'x'.repeat(256 * 1024)}\n`,
    'components/ui/hidden.tsx': 'const Hidden = () => <div />\n',
    'components/ui/big-button.tsx':
      'export function Button() {\n  return <button />\n}\n\nexport const buttonVariants = () => ""\n',
    'components/ui/host.tsx':
      "import { Host } from '/Users/example-person/private-customer/src/Host'\nexport { Host }\n",
    'components/ui/drive.tsx':
      "import { Drive } from 'C:\\\\Users\\\\example-person\\\\Drive'\nexport { Drive }\n",
    'components/ui/url.tsx':
      "import { Url } from 'file:///Users/example-person/Url.tsx'\nexport { Url }\n",
    'components/ui/encoded.tsx':
      "import { Encoded } from 'file:%2FUsers%2Fexample-person%2Fprivate-customer%2FHost'\nexport { Encoded }\n",
    'components/ui/garbled.tsx':
      "import { Garbled } from 'file:%2FUsers%2Fexample-person%ZZ'\nexport { Garbled }\n",
    'components/ui/long.tsx': `import { Long } from '${'x'.repeat(1025)}'\nexport { Long }\n`,
  };
  const imported = await importProjectDesignSystem(await project(t, files), SHADCN, KIT);
  assert.equal(imported.status, 'imported');
  const { project: source } = imported.system.provenance as Extract<
    typeof imported.system.provenance,
    { project: unknown }
  >;
  const skip = (file: string, reason: string, detail: string | null = null) => ({
    file: `components/ui/${file}`,
    reason,
    detail,
  });
  assert.deepEqual(source.library?.skipped, [
    skip('1-up.tsx', 'no_exports'),
    skip('button.tsx', 'duplicate_export', 'Button, buttonVariants'),
    skip('charts', 'not_a_component'),
    skip('date_picker.tsx', 'not_a_component'),
    skip('drive.tsx', 'unsupported_import', '…/Drive'),
    skip('encoded.tsx', 'unsupported_import', '…/Host'),
    skip('garbled.tsx', 'unsupported_import', 'a local file'),
    skip('ghost.tsx', 'unsupported_import', 'components/ui/missing'),
    skip('hidden.tsx', 'no_exports'),
    skip('host.tsx', 'unsupported_import', '…/Host'),
    skip('huge.tsx', 'unreadable'),
    skip('long.tsx', 'unsupported_import', `${'x'.repeat(199)}…`),
    skip('notice.tsx', 'needs_left_out', 'components/ui/sonner.tsx'),
    skip('sonner.tsx', 'unsupported_import', 'next-themes'),
    skip('url.tsx', 'unsupported_import', '…/Url.tsx'),
    skip('use-toast.ts', 'not_a_component'),
  ]);
  assert.equal(source.library?.skippedCount, 13);
  assert.equal(source.library?.partialCount, 3);
  assert.equal(source.library?.components.Button, 'components/ui/big-button.tsx');
  for (const kept of ['1-up', 'button', 'hidden'])
    assert.ok(Object.hasOwn(imported.system.files, `components/ui/${kept}.tsx`), kept);

  // The kit exports without the files left out, and names no host path.
  await saveDesignSystem(imported.system, {
    mutationId: 'library-export',
    baseVersion: null,
    savedBy: { actor: 'user' },
  });
  const destination = await mkdtemp(join(tmpdir(), 'library-export-'));
  t.after(() => rm(destination, { recursive: true, force: true }));
  await exportDesignSystem({ id: KIT.id, version: imported.system.version }, destination);
  const document = await readFile(join(destination, 'document.json'), 'utf8');
  assert.match(document, /…\/Host/);
  assert.doesNotMatch(document, /example-person/);
  const notice = await readFile(join(destination, 'src', LIBRARY_CATALOG_NOTICE), 'utf8');
  assert.match(
    notice,
    /^The demos in catalog\.json are taken from the component demos of shadcn\/ui/,
  );
  assert.match(notice, /MIT License/);
});
