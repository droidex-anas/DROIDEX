// The design compiler, on a worker thread of the sidecar. It turns one
// revision's source into a self-contained preview document and never executes
// that source: esbuild bundles text and Tailwind scans text (spec §6).

import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { parentPort } from 'node:worker_threads';
import { applyBackgroundPriority } from '../processes/subprocessPriority.js';
import postcss from 'postcss';
import { CanvasCommandError } from './canvasError.js';
import { boundDiagnostics } from './canvasDiagnostics.js';
import { catalogBuildFailures, catalogDesign, standaloneFailures } from './catalogCheck.js';
import { entryModule } from './catalogEntryModule.js';
import {
  DamagedRuntimeError,
  ownedCanvasRuntimeDir,
  startCanvasRuntime,
  stopCanvasRuntime,
} from './canvasRuntime.js';
import {
  CompileCancelledError,
  CompileFailedError,
  RUNTIME_UNAVAILABLE,
  type CompileInput,
  type CompiledDesign,
  type CompilerRequest,
  type CompilerResponse,
  type CompilerUnavailableReason,
  type EditedSource,
  type KitEntryCompileInput,
  type KitPreviewCompileInput,
} from './compiler.js';
import { EARLY_FAILURE_SCRIPT, ROOT_ELEMENT_ID, bundleDesign } from './designBundle.js';
import { checkCodeQuality } from './designCodeQuality.js';
import { DESIGN_ENTRY, designEntryDiagnostic } from './designEntry.js';
import { checkDesignSystemAdherence } from './designSystemAdherence.js';
import { buildDesignStylesheet } from './designStylesheet.js';
import { kitModes } from './designSystemDocument.js';
import { readDesignSystem, type DesignSystem } from './designSystems.js';
import { withPicks } from './entryPicks.js';
import { resolveKitAssetReferences } from './kitAssets.js';
import { KIT_CATALOG_FILE, readKitCatalog, type KitFailure } from './kitCatalog.js';
import { kitTailwindTheme } from './kitTailwindTheme.js';
import { moduleDeclarations } from './moduleDeclarations.js';
import { applyElementEdit, type SourceChange } from './sourceElementEdits.js';
import { SourceElementError } from './sourceElementError.js';
import { instrumentSource } from './sourceElements.js';
import { editLayer } from './sourceStructureEdits.js';
import { resolveStyleChange } from './styleEdits.js';
import { unboundNameDiagnostics } from './unboundNames.js';
import type {
  CanvasDiagnostic,
  DesignSystemRef,
  ElementEdit,
  SourceFiles,
} from '@droidex/protocol';

const COMPILER_RECOVERY = 'The design compiler could not finish. Retry the build.';
const ENTRY_STAGE = JSON.stringify({
  display: 'flex',
  minHeight: '100vh',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 32,
  boxSizing: 'border-box',
});

/**
 * Compiles one revision into a document the preview host can load in an
 * opaque-origin frame with no network access. Rejects with
 * `CompileFailedError` when the source is wrong and `CompileCancelledError`
 * when `signal` aborts; `signal` is checked between stages, because neither
 * esbuild nor Tailwind can be interrupted mid-stage.
 */
export async function compileDesign(
  input: CompileInput,
  signal: AbortSignal,
): Promise<CompiledDesign> {
  if (input.kind === 'kitPreview')
    return compileUnderKit({ [DESIGN_ENTRY]: input.example }, input.kit, input.mode, signal);
  if (input.kind === 'kitEntry')
    return compileUnderKit({ [DESIGN_ENTRY]: stagedEntry(input) }, input.kit, input.mode, signal);
  const entryDiagnostic = designEntryDiagnostic(Object.keys(input.files));
  if (entryDiagnostic) throw new CompileFailedError([entryDiagnostic]);
  const system = await readDesignSystem(input.designSystem);
  stopIfCancelled(signal);

  let instrumented: ReturnType<typeof instrumentSource>;
  const selectionDiagnostics: CanvasDiagnostic[] = [];
  try {
    instrumented = instrumentSource(input.files, input.revisionId);
  } catch (error) {
    if (!(error instanceof SourceElementError)) throw error;
    if (error.code === 'selection_limit') {
      instrumented = { files: input.files, elements: [], outline: { nodes: [], truncated: true } };
      selectionDiagnostics.push({ code: 'selection_unavailable', message: error.message });
    } else {
      throw new CompileFailedError([
        {
          code: 'syntax_error',
          message: error.message,
          file: error.file,
          line: error.line,
          column: error.column,
        },
      ]);
    }
  }
  stopIfCancelled(signal);
  const bundle = await bundleDesign({ files: instrumented.files, kitFiles: system.files });
  stopIfCancelled(signal);
  if (!bundle.ok) throw new CompileFailedError(bundle.diagnostics);
  // Checked once every import resolves, so the missing name is the only fault left.
  const unbound = unboundNameDiagnostics(input.files);
  if (unbound.length > 0) throw new CompileFailedError(unbound);
  // The design's own files, never the kit's: the kit is the standard they are held to.
  const adherence = checkDesignSystemAdherence(input.files, system, input.designSystemAdherence);
  if (adherence.status === 'failed') throw new CompileFailedError(adherence.diagnostics);
  const stylesheet = await buildDesignStylesheet(input.files, system);
  stopIfCancelled(signal);
  if (!stylesheet.ok) throw new CompileFailedError(stylesheet.diagnostics);
  let codeQuality: CanvasDiagnostic[] = [];
  try {
    codeQuality = checkCodeQuality(input.files, system, input.designSystemAdherence);
  } catch (error) {
    // Its findings are advice, so a fault in the checker costs only them, never the build.
    console.error('Canvas code-quality check failed:', error);
  }

  const html = previewDocument(stylesheet.css, bundle.js, input.designSystem.mode);
  return {
    artifactId: createHash('sha256').update(html).digest('hex'),
    html,
    diagnostics: boundDiagnostics([
      ...selectionDiagnostics,
      ...bundle.warnings,
      ...adherence.diagnostics,
      ...codeQuality,
    ]),
    elements: instrumented.elements,
    outline: instrumented.outline,
  };
}

/**
 * A kit example, or the kit's catalog, as a design under that kit. Nothing on
 * it can be selected, and the kit is not held to its own rules.
 */
async function compileUnderKit(
  files: SourceFiles,
  kit: KitPreviewCompileInput['kit'],
  mode: DesignSystemRef['mode'],
  signal: AbortSignal,
): Promise<CompiledDesign> {
  const bundle = await bundleDesign({ files, kitFiles: kit.files });
  stopIfCancelled(signal);
  if (!bundle.ok) throw new CompileFailedError(bundle.diagnostics);
  const unbound = unboundNameDiagnostics(files);
  if (unbound.length > 0) throw new CompileFailedError(unbound);
  const stylesheet = await buildDesignStylesheet(files, kit);
  stopIfCancelled(signal);
  if (!stylesheet.ok) throw new CompileFailedError(stylesheet.diagnostics);

  const html = previewDocument(stylesheet.css, bundle.js, mode);
  return {
    artifactId: createHash('sha256').update(html).digest('hex'),
    html,
    diagnostics: boundDiagnostics(bundle.warnings),
    elements: [],
    outline: { nodes: [], truncated: false },
  };
}

/** The entry's module, centred on an otherwise empty page, with the picks written on it. */
function stagedEntry({ entry, picks }: Pick<KitEntryCompileInput, 'entry' | 'picks'>): string {
  let jsx: string;
  try {
    jsx = withPicks(entry, picks);
  } catch (error) {
    if (!(error instanceof SourceElementError)) throw error;
    throw new CompileFailedError([{ code: 'invalid_input', message: error.message }]);
  }
  // Inline styles, because a kit's Tailwind theme may not define the usual utilities.
  return entryModule(entry, `<main style={${ENTRY_STAGE}}>\n${jsx}\n</main>`);
}

/** Why the kit's catalog is unusable, else each entry on its own, then all of them built under the kit. */
async function checkCatalog(
  kit: KitPreviewCompileInput['kit'],
  signal: AbortSignal,
): Promise<KitFailure[]> {
  const read = readKitCatalog(kit.files);
  if ('problem' in read)
    return [
      {
        entry: null,
        diagnostic: { code: 'invalid_input', message: read.problem, file: KIT_CATALOG_FILE },
      },
    ];
  if (read.catalog.length === 0) return [];
  const standalone = standaloneFailures(read.catalog);
  if (standalone.length > 0) return standalone;
  stopIfCancelled(signal);
  try {
    await compileUnderKit(catalogDesign(read.catalog), kit, 'light', signal);
    return [];
  } catch (error) {
    if (!(error instanceof CompileFailedError)) throw error;
    return catalogBuildFailures(read.catalog, error.diagnostics);
  }
}

function stopIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new CompileCancelledError();
}

/**
 * One document, with the stylesheet and the bundle inline. The preview host
 * loads it with no network, so an external reference would simply be missing;
 * kit images are the preview host's to serve. Every design frame and kit
 * preview is a fixed viewport, so a reserved scrollbar gutter, whether the kit
 * or the design asks for it, would only show as an empty strip down its right
 * edge. Exported apps keep the rule. The root fills the viewport, so a design's
 * h-full root follows its frame when the user resizes it.
 */
function previewDocument(css: string, js: string, mode: DesignSystemRef['mode']): string {
  return `<!doctype html>
<html lang="en" data-mode="${mode}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<script>
${EARLY_FAILURE_SCRIPT}
</script>
<style>
${escapeClosingTag(resolveKitAssetReferences(css), 'style')}
html { scrollbar-gutter: auto; }
html, body, #${ROOT_ELEMENT_ID} { height: 100%; }
</style>
</head>
<body>
<div id="${ROOT_ELEMENT_ID}"></div>
<script>
${escapeClosingTag(resolveKitAssetReferences(js), 'script')}
</script>
</body>
</html>
`;
}

// A closing tag inside inline content would end the element early, and HTML
// matches it without regard to case. The only place the sequence can survive
// minification is a string or a CSS identifier, where the backslash is an
// escape for the slash and the value is unchanged.
function escapeClosingTag(content: string, tag: 'style' | 'script'): string {
  return content.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1');
}

// ── Compiler transport ───────────────────────────────────────────────
// One message per request, correlated by `requestId`. Requests run
// independently; `CanvasBuilds` (Task 3b) decides how many are in flight.

if (!parentPort) throw new Error('The design compiler must run as a worker thread.');
const port = parentPort;
const running = new Map<number, AbortController>();

// The runtime is checked and loaded once, on the first request that needs it:
// parser-only requests (`readModules`, `writePicks`) never load the runtime's
// esbuild or Tailwind, while compile/check/edit requests still vouch for the full runtime
// before loading any module from it.
let runtimeFault: string | null | undefined;

function ensureCanvasRuntime(): string | null {
  if (runtimeFault !== undefined) return runtimeFault;
  runtimeFault = startCanvasRuntime(ownedCanvasRuntimeDir);
  if (runtimeFault !== null) console.error('Canvas runtime is incomplete:', runtimeFault);
  return runtimeFault;
}

// Only the loop that spawned a child reaps it, and esbuild's `stop()` kills its
// service child without waiting for it, so a thread that ended first would leave
// the service <defunct> for the sidecar's whole life. The spawn channel names
// each child this thread starts, and shutdown waits for their exits. The
// service does the heavy work, so it runs at background priority.
const children = new Set<ChildProcess>();
subscribe('child_process', (message) => {
  const { process: child } = message as { process: ChildProcess };
  children.add(child);
  child.once('spawn', () => applyBackgroundPriority(child));
  // A child that failed to spawn reports an error and never exits.
  const forget = () => children.delete(child);
  child.once('exit', forget);
  child.once('error', forget);
});

function send(response: CompilerResponse): void {
  port.postMessage(response);
}

port.on('message', (request: CompilerRequest) => {
  if (request.type === 'cancel') {
    running.get(request.requestId)?.abort();
    return;
  }
  if (request.type === 'shutdown') {
    void shutdown(request.requestId);
    return;
  }
  // Reading modules needs only the parser, never the runtime.
  if (request.type === 'readModules') {
    const modules = request.sources.map(moduleDeclarations);
    send({ requestId: request.requestId, status: 'modules', modules } satisfies CompilerResponse);
    return;
  }
  if (request.type === 'writePicks') {
    send(pickedEntry(request));
    return;
  }
  if (ensureCanvasRuntime() !== null) {
    send({
      requestId: request.requestId,
      status: 'unavailable',
      reason: 'damaged-runtime',
      message: RUNTIME_UNAVAILABLE,
    });
    return;
  }
  // Reads the kit's Tailwind theme, so only once the runtime is vouched for.
  if (request.type === 'checkAdherence') {
    const { requestId, files, kit } = request;
    try {
      const { diagnostics } = checkDesignSystemAdherence(files, kit, 'guide');
      send({
        requestId,
        status: 'adherenceChecked',
        diagnostics: boundDiagnostics(diagnostics),
      } satisfies CompilerResponse);
    } catch (error) {
      send({ requestId, ...outcomeOf(error) } satisfies CompilerResponse);
    }
    return;
  }
  const controller = new AbortController();
  running.set(request.requestId, controller);
  if (request.type === 'edit') {
    void runEdit(request, controller.signal).finally(() => running.delete(request.requestId));
  } else if (request.type === 'checkCatalog') {
    void runCatalogCheck(request, controller.signal).finally(() => {
      running.delete(request.requestId);
    });
  } else {
    void runCompile(request.requestId, request.input, controller.signal).finally(() => {
      running.delete(request.requestId);
    });
  }
});

function pickedEntry({
  requestId,
  entry,
  picks,
}: Extract<CompilerRequest, { type: 'writePicks' }>): CompilerResponse {
  try {
    return { requestId, status: 'picked', jsx: withPicks(entry, picks) };
  } catch (error) {
    if (!(error instanceof SourceElementError)) throw error;
    return { requestId, status: 'edit_failed', code: 'invalid_edit', message: error.message };
  }
}

async function runEdit(
  request: Extract<CompilerRequest, { type: 'edit' }>,
  signal: AbortSignal,
): Promise<void> {
  const { requestId, files, elements, edit, designSystem } = request;
  try {
    stopIfCancelled(signal);
    let edited: EditedSource;
    if ('layer' in edit) {
      edited = editLayer(files, edit.layer.nodeId, edit.change);
    } else {
      const change = await sourceChange(edit.change, designSystem);
      stopIfCancelled(signal);
      edited = {
        files: applyElementEdit(files, elements, { element: edit.element, change }),
        landed: null,
      };
    }
    stopIfCancelled(signal);
    send({ requestId, status: 'edited', ...edited } satisfies CompilerResponse);
  } catch (error) {
    if (error instanceof SourceElementError) {
      const code = error.code === 'selection_limit' ? 'stale_reference' : error.code;
      send({
        requestId,
        status: 'edit_failed',
        code,
        message: error.message,
      } satisfies CompilerResponse);
    } else if (error instanceof CompileCancelledError) {
      send({ requestId, status: 'cancelled' } satisfies CompilerResponse);
    } else if (error instanceof CanvasCommandError && error.code !== 'storage_failed') {
      send({
        requestId,
        status: 'edit_failed',
        code: 'invalid_edit',
        message: error.message,
      } satisfies CompilerResponse);
    } else {
      console.error('Canvas element edit failed:', error);
      send({
        requestId,
        status: 'unavailable',
        reason: 'lost-compiler',
        message: COMPILER_RECOVERY,
      } satisfies CompilerResponse);
    }
  }
}

/** Resolves each style of a style edit against the pinned kit. */
async function sourceChange(
  change: Extract<ElementEdit, { element: unknown }>['change'],
  designSystem: DesignSystemRef,
): Promise<SourceChange> {
  if (change.kind !== 'style') return change;
  const system = await readDesignSystem(designSystem);
  const tokens = kitTokens(system, designSystem.mode);
  return {
    kind: 'style',
    styles: change.styles.map((style) => ({
      property: style.property,
      resolution: resolveStyleChange(style, tokens),
    })),
    theme: kitTailwindTheme(system),
  };
}

/** The kit's tokens in one mode: those its CSS declares, overridden by the mode's own values. */
function kitTokens(kit: DesignSystem, mode: DesignSystemRef['mode']): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const [path, css] of Object.entries(kit.files)) {
    if (!path.endsWith('.css')) continue;
    postcss.parse(css).walkDecls((declaration) => {
      if (declaration.prop.startsWith('--')) tokens[declaration.prop] = declaration.value;
    });
  }
  return { ...tokens, ...kitModes(kit.sections)[mode] };
}

/** Stops the service process, waits until this thread has reaped it, and ends the thread. */
async function shutdown(requestId: number): Promise<void> {
  for (const controller of running.values()) controller.abort();
  try {
    await stopCanvasRuntime();
    await Promise.all([...children].map((child) => once(child, 'exit')));
  } catch (error) {
    console.error('Canvas compiler shutdown failed:', error);
  }
  send({ requestId, status: 'stopped' });
  process.exit(0);
}

async function runCatalogCheck(
  { requestId, kit }: Extract<CompilerRequest, { type: 'checkCatalog' }>,
  signal: AbortSignal,
): Promise<void> {
  try {
    const failures = await checkCatalog(kit, signal);
    send({ requestId, status: 'catalogChecked', failures } satisfies CompilerResponse);
  } catch (error) {
    send({ requestId, ...outcomeOf(error) } satisfies CompilerResponse);
  }
}

async function runCompile(
  requestId: number,
  input: CompileInput,
  signal: AbortSignal,
): Promise<void> {
  try {
    const design = await compileDesign(input, signal);
    send({ requestId, status: 'ready', design } satisfies CompilerResponse);
  } catch (error) {
    send({ requestId, ...outcomeOf(error) } satisfies CompilerResponse);
  }
}

function outcomeOf(
  error: unknown,
):
  | { status: 'failed'; diagnostics: CanvasDiagnostic[] }
  | { status: 'cancelled' }
  | { status: 'unavailable'; reason: CompilerUnavailableReason; message: string } {
  if (error instanceof CompileCancelledError) return { status: 'cancelled' };
  if (error instanceof DamagedRuntimeError) {
    console.error('Canvas runtime is incomplete:', error.message);
    return { status: 'unavailable', reason: 'damaged-runtime', message: RUNTIME_UNAVAILABLE };
  }
  if (error instanceof CompileFailedError)
    return { status: 'failed', diagnostics: boundDiagnostics(error.diagnostics) };
  // A revision pinning a kit version that is not there is the revision's
  // problem; a storage failure is the machine's.
  if (error instanceof CanvasCommandError) {
    if (error.code === 'storage_failed')
      return { status: 'unavailable', reason: 'lost-compiler', message: error.message };
    return {
      status: 'failed',
      diagnostics: [{ code: 'missing_design_system', message: error.message }],
    };
  }
  console.error('Canvas compile failed unexpectedly:', error);
  return { status: 'unavailable', reason: 'lost-compiler', message: COMPILER_RECOVERY };
}
