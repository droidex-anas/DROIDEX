// A new app from one kit version: the source tree a canvas export writes, with
// a starter screen in place of a design, the kit's guidance as DESIGN.md and
// rules for coding agents as AGENTS.md. Like the kit export it is a host
// action: Electron main chooses the empty folder and alone holds the token for
// this route, so no renderer or agent command can name a destination.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, isAbsolute, resolve } from 'node:path';
import { z } from 'zod/v3';
import { canvasError } from './canvasError.js';
import {
  exportDestinationSchema,
  kitSourceFiles,
  serveExportRequest,
  writeExport,
  type ExportFile,
} from './canvasExport.js';
import { BUILD_SCRIPT, exportPackageJson } from './canvasExportBuild.js';
import { codeSpan, markdownText } from './canvasProjectExport.js';
import { kitPrimitives } from './designSystemBrief.js';
import { kitGuidance, kitModes } from './designSystemDocument.js';
import { readDesignSystem, type DesignSystem } from './designSystems.js';
import { kitImageFiles, referencedKitAssetIds } from './kitAssets.js';
import { readKitCatalog } from './kitCatalog.js';
import type { DesignSystemRef } from '@droidex/protocol';
import { designSystemRefSchema } from './schema.js';

const appRequestSchema = z
  .object({ ref: designSystemRefSchema, destinationDirectory: exportDestinationSchema })
  .strict();

const PAGE_PADDING = '--ds-space-6';

/** Lets editors and agents resolve the kit import `build.mjs` aliases. */
const APP_TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      jsx: 'react-jsx',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      paths: { '@droidex/design-system': ['./design-system/index.tsx'] },
    },
    include: ['src', 'design-system'],
  },
  null,
  2,
)}\n`;

/** Writes a new app built on the kit version into the empty folder, named after the folder. */
async function createDesignSystemApp(
  ref: DesignSystemRef,
  destinationDirectory: string,
  signal?: AbortSignal,
): Promise<{ filesWritten: number }> {
  if (!isAbsolute(destinationDirectory))
    throw canvasError('invalid_input', 'Choose a folder for the app in DROIDEX first.');
  const directory = resolve(destinationDirectory);
  const kit = await readDesignSystem(ref);
  signal?.throwIfAborted();
  const name = basename(directory);
  const starter = starterScreen(name, kit);
  const kitSources = [...Object.values(kit.files), ...Object.values(kit.examples)];
  const files: ExportFile[] = [
    { path: 'src/main.tsx', content: starter },
    ...kitSourceFiles(kit, ref.mode),
    { path: 'DESIGN.md', content: kitGuidance(kit.name, kit.sections) },
    { path: 'AGENTS.md', content: agentRules(kit) },
    ...(await kitImageFiles(referencedKitAssetIds(kitSources), signal)),
    {
      path: 'package.json',
      content: await exportPackageJson(
        packageName(name),
        [starter, ...Object.values(kit.files)],
        signal,
      ),
    },
    { path: 'build.mjs', content: BUILD_SCRIPT },
    { path: 'tsconfig.json', content: APP_TSCONFIG },
    { path: '.gitignore', content: 'node_modules/\ndist/\n' },
    { path: 'README.md', content: appReadme(name, kit) },
  ];
  await writeExport(directory, files, signal);
  return { filesWritten: files.length };
}

/**
 * The app's name and one line in the kit's own type. It uses no primitive,
 * since each kit's differ, and pads the page only with a spacing token the kit has.
 */
function starterScreen(appName: string, kit: DesignSystem): string {
  const padding = Object.hasOwn(kitModes(kit.sections).light, PAGE_PADDING)
    ? ` className="p-[var(${PAGE_PADDING})]"`
    : '';
  return `// The app's first screen. Replace it with real screens built from
// @droidex/design-system, as AGENTS.md says.
export default function App() {
  return (
    <main${padding}>
      <h1>{${JSON.stringify(appName)}}</h1>
      <p>{${JSON.stringify(`Built with ${kit.name}.`)}}</p>
    </main>
  );
}
`;
}

function agentRules(kit: DesignSystem): string {
  // Components only: a kit entry may also export plain values (DROIDEX's iconNames).
  const primitives = kitPrimitives(kit).filter((name) => /^[A-Z]/.test(name));
  const read = readKitCatalog(kit.files);
  const catalog = 'catalog' in read ? read.catalog.map(({ name }) => name) : [];
  const rules = [
    "Read `DESIGN.md` before building UI. It is the design system's guidance for this app.",
    ...(primitives.length > 0
      ? [
          `Build UI from the design system's primitives, imported from \`@droidex/design-system\`: ${primitives.map(codeSpan).join(', ')}. \`canvas-export/examples/\` shows them in use.`,
        ]
      : []),
    ...(catalog.length > 0
      ? [
          `Start from the design system's catalog where an entry fits: ${catalog.map((name) => `“${markdownText(name)}”`).join(', ')}. Each entry's JSX is in \`design-system/catalog.json\`.`,
        ]
      : []),
    "Take every colour, type style, space, radius and shadow from the design system's tokens, whose light and dark values are in `canvas-export/modes.json`, or from the Tailwind classes they map to in `canvas-export/tailwind-config.json`. Never write raw values such as hex colours or pixel sizes, and never Tailwind's default palette classes such as `bg-blue-500`.",
    'Put new shared components in `src/components/`, composed from the primitives. `src/main.tsx` default-exports the root component.',
    'Before you finish UI work in a DROIDEX chat, run its `design_system_check` tool and fix what it finds.',
    'Leave `design-system/` and `canvas-export/` as they are: they are a pinned copy of the design system version `design-system.json` names. When the design system itself should change, ask the user, who changes it in DROIDEX and copies the new version in.',
    'Build with `npm install`, then `npm run build`, which writes `dist/`. `npm run preview` builds and serves it at http://127.0.0.1:4173.',
  ];
  return `# Agent instructions

This app is built on version ${String(kit.version)} of ${markdownText(kit.name)}, its design system, copied into \`design-system/\` and imported as \`@droidex/design-system\`.

${rules.map((rule) => `- ${rule}`).join('\n')}
`;
}

function appReadme(appName: string, kit: DesignSystem): string {
  return `# ${markdownText(appName)}

An app built on version ${String(kit.version)} of ${markdownText(kit.name)}, a design system made in DROIDEX. Its interface starts at \`src/main.tsx\`, which default-exports the root component. \`DESIGN.md\` is the design system's guidance, and \`AGENTS.md\` holds the rules coding agents follow here.

The design system is copied into \`design-system/\` and imported as \`@droidex/design-system\`; \`design-system.json\` names its version, and \`canvas-export/modes.json\` the mode the app starts in. \`canvas-export/\` holds its light and dark token values and Tailwind theme, which \`build.mjs\` reads, and its examples. Any fonts it embeds are copied into \`fonts/\`, and any images it refers to into \`assets/\`.

Use Node.js 22 and npm. Run \`npm install\`, then \`npm run build\` to bundle \`src/\` with esbuild and Tailwind 3 into \`dist/\`, or \`npm run preview\` to build and serve it at http://127.0.0.1:4173.
`;
}

/** The folder's name as a valid npm package name, or `app` when none of it is usable. */
function packageName(folder: string): string {
  const name = folder
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 214);
  return name === '' ? 'app' : name;
}

export function serveDesignSystemApp(
  request: IncomingMessage,
  response: ServerResponse,
  token: string | undefined,
): boolean {
  if (request.url !== '/canvas/design-system-app') return false;
  serveExportRequest(request, response, token, (input, signal) => {
    const parsed = appRequestSchema.safeParse(input);
    if (!parsed.success)
      throw canvasError('invalid_input', 'Choose a design system to make an app from.');
    return createDesignSystemApp(parsed.data.ref, parsed.data.destinationDirectory, signal);
  });
  return true;
}
