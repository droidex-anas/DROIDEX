// A shadcn/ui library's components as kit files: each copied with its `@/`
// imports pointed at the kit's own files, its token references read as the
// kit's tokens and its "use client" directive gone, and an entry that exports
// what each exports, as the compiler process reads them (moduleDeclarations.ts).

import path from 'node:path';
import type { ModuleDeclarations, ModuleExport } from './compilerModules.js';
import { DESIGN_PACKAGE_ENTRIES } from './designPackages.js';
import { MAX_LIBRARY_EXPORTS, type LibrarySkip, type CanvasDiagnostic } from '@droidex/protocol';
import { withKitTokens } from './libraryTheme.js';

/** Where the kit keeps the library's cn() helper. */
export const KIT_UTILS_FILE = 'lib/utils.ts';
export const COMPONENT_NAME = /^[a-z0-9][a-z0-9-]*$/i;

const UI_FOLDER = 'components/ui';
const USE_CLIENT = /^\s*(['"])use client\1;?[^\S\n]*\n?/;
// A name the kit entry and its provenance can export.
const EXPORT_NAME = /^[A-Za-z$][\w$]*$/;

/** A component file of the library's ui folder. */
export interface LibraryComponent {
  /** Its file name without `.tsx`, which is also its name in the kit's ui folder. */
  name: string;
  file: string;
  text: string;
  /** What its text imports and exports. */
  module: ModuleDeclarations;
}

/** The import specifiers components.json names the ui folder and cn() helper by. */
export interface LibraryAliases {
  ui: string;
  utils: string;
}

interface KitModule {
  file: string;
  source: string;
  exports: ModuleExport[];
  /** The other components it imports, by name. */
  needs: string[];
}

/**
 * The components as kit files and the entry that exports them, and a review
 * record for each file left out or kept with exports the entry does not take.
 * One that imports what the canvas cannot load, a sibling the ui folder lacks
 * included, is left out, and so is one that needs a component left out, until
 * none does. A library none of whose components export anything the kit can
 * name is refused.
 */
export function kitComponents(
  library: readonly LibraryComponent[],
  /** Every file of the ui folder, read or not. */
  folderFiles: ReadonlySet<string>,
  aliases: LibraryAliases,
  kitNames: Readonly<Record<string, string>>,
  diagnostics: CanvasDiagnostic[],
):
  | {
      entry: string;
      files: [string, string][];
      components: Record<string, string>;
      skipped: LibrarySkip[];
    }
  | { problem: string } {
  const modules = new Map<string, KitModule>();
  const skipped: LibrarySkip[] = [];
  for (const component of library) {
    const module = kitModule(component, aliases, kitNames);
    if ('problem' in module) {
      diagnostics.push({
        code: 'unsupported_import',
        message: module.problem,
        file: component.file,
      });
      skipped.push({
        file: component.file,
        reason: 'unsupported_import',
        detail: module.specifier,
      });
    } else modules.set(component.name, module);
  }
  skipped.push(...leaveOutUnmetNeeds(modules, folderFiles, diagnostics));
  if (modules.size === 0) return { problem: `No component in ${aliases.ui} could be copied.` };
  const components: Record<string, string> = {};
  const lines: string[] = [];
  const files: [string, string][] = [];
  let unnamed: string | null = null;
  for (const [name, module] of modules) {
    const duplicates: string[] = [];
    const overLimit: string[] = [];
    const exported = entryExports(module.exports, name).filter(({ exportedName }) => {
      if (!Object.hasOwn(components, exportedName)) {
        if (Object.keys(components).length >= MAX_LIBRARY_EXPORTS) {
          overLimit.push(exportedName);
          return false;
        }
        components[exportedName] = module.file;
        return true;
      }
      diagnostics.push({
        code: 'invalid_input',
        message: `${module.file} exports ${exportedName}, as ${components[exportedName]} does; the kit exports the first.`,
        file: module.file,
      });
      duplicates.push(exportedName);
      return false;
    });
    if (overLimit.length > 0)
      diagnostics.push({
        code: 'invalid_input',
        message: `A kit exports at most ${String(MAX_LIBRARY_EXPORTS)} names, so ${module.file} is kept without exporting ${overLimit.join(', ')}.`,
        file: module.file,
      });
    if (exported.length > 0)
      lines.push(
        `export { ${exported.map(({ exportedName, binding }) => bindingClause(binding, exportedName)).join(', ')} } from './${UI_FOLDER}/${name}';`,
      );
    if (duplicates.length > 0)
      skipped.push({
        file: module.file,
        reason: 'duplicate_export',
        detail: duplicates.join(', '),
      });
    else if (exported.length === 0) {
      unnamed ??= module.file;
      if (overLimit.length === 0)
        diagnostics.push({
          code: 'manual_interpretation_required',
          message: `${module.file} exports nothing the kit recognises, so the kit's entry does not export it.`,
          file: module.file,
        });
      skipped.push({ file: module.file, reason: 'no_exports', detail: null });
    }
    files.push([kitComponentPath(name), module.source]);
  }
  if (lines.length === 0)
    return {
      problem: `No component in ${aliases.ui} exports anything the kit recognises${unnamed === null ? '' : `, starting with ${unnamed}`}.`,
    };
  return { entry: `${lines.join('\n')}\n`, files, components, skipped };
}

/**
 * Removes each module that imports a sibling not among `modules`, until none
 * does, and returns why each was left out: the sibling was left out itself, or
 * the ui folder does not have it.
 */
function leaveOutUnmetNeeds(
  modules: Map<string, KitModule>,
  folderFiles: ReadonlySet<string>,
  diagnostics: CanvasDiagnostic[],
): LibrarySkip[] {
  const skipped: LibrarySkip[] = [];
  for (let removed = true; removed; ) {
    removed = false;
    for (const [name, module] of modules) {
      const missing = module.needs.find((need) => !modules.has(need));
      if (missing === undefined) continue;
      const sibling = path.posix.join(path.posix.dirname(module.file), missing);
      const leftOut = folderFiles.has(`${sibling}.tsx`);
      diagnostics.push({
        code: 'unsupported_import',
        message: `${module.file} was left out: it imports ${missing}, which ${leftOut ? 'was left out' : 'the ui folder does not have'}.`,
        file: module.file,
      });
      skipped.push(
        leftOut
          ? { file: module.file, reason: 'needs_left_out', detail: `${sibling}.tsx` }
          : { file: module.file, reason: 'unsupported_import', detail: sibling },
      );
      modules.delete(name);
      removed = true;
    }
  }
  return skipped;
}

/**
 * The exports the kit entry re-exports from one module, each once, with the
 * module's own name for it: a default export by the name it declares, or else
 * by the component's name in PascalCase.
 */
export function entryExports(
  exports: readonly ModuleExport[],
  componentName: string,
): { exportedName: string; binding: string }[] {
  const entries = new Map<string, string>();
  for (const each of exports) {
    const exportedName = each.isDefault ? (each.name ?? pascalCase(componentName)) : each.name;
    if (!EXPORT_NAME.test(exportedName) || entries.has(exportedName)) continue;
    entries.set(exportedName, each.isDefault ? 'default' : exportedName);
  }
  return [...entries].map(([exportedName, binding]) => ({ exportedName, binding }));
}

/** An import or export specifier that names `binding` as `name`. */
export function bindingClause(binding: string, name: string): string {
  return binding === name ? name : `${binding} as ${name}`;
}

/** Where the kit keeps its copy of the library component `name`. */
export function kitComponentPath(name: string): string {
  return `${UI_FOLDER}/${name}.tsx`;
}

function pascalCase(name: string): string {
  return name
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
}

/** A component with its imports pointed at the kit's files, or why the canvas cannot load it. */
export function kitModule(
  { file, text, module }: LibraryComponent,
  aliases: LibraryAliases,
  kitNames: Readonly<Record<string, string>>,
): KitModule | { problem: string; specifier: string } {
  const needs: string[] = [];
  const rewrites: { start: number; end: number; kitSpecifier: string }[] = [];
  for (const { text: specifier, start, end, loads } of module.specifiers) {
    const kitSpecifier = componentSpecifier(specifier, aliases);
    if (kitSpecifier === null) {
      if (!loads) continue;
      return {
        problem: `${file} was left out: it imports ${specifier}, which the canvas cannot load.`,
        specifier,
      };
    }
    if (loads && kitSpecifier.startsWith('./')) needs.push(kitSpecifier.slice('./'.length));
    rewrites.push({ start, end, kitSpecifier });
  }
  let source = text;
  // From the last, so the earlier offsets still hold.
  for (const { start, end, kitSpecifier } of rewrites.sort(
    (left, right) => right.start - left.start,
  ))
    source = source.slice(0, start) + kitSpecifier + source.slice(end);
  return {
    file,
    source: withKitTokens(source, kitNames).replace(USE_CLIENT, ''),
    exports: module.exports,
    needs,
  };
}

/** Where an import of a library component points in the kit, or null for one the canvas cannot load. */
function componentSpecifier(specifier: string, aliases: LibraryAliases): string | null {
  if (specifier === aliases.utils) return `../../${KIT_UTILS_FILE.replace(/\.ts$/, '')}`;
  let sibling: string | null = null;
  if (specifier.startsWith(`${aliases.ui}/`)) sibling = specifier.slice(aliases.ui.length + 1);
  else if (specifier.startsWith('./')) sibling = specifier.slice('./'.length);
  if (sibling !== null) return COMPONENT_NAME.test(sibling) ? `./${sibling}` : null;
  return DESIGN_PACKAGE_ENTRIES.has(specifier) ? specifier : null;
}
