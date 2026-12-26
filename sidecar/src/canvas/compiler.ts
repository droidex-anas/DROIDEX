// The sidecar's half of the design compiler: one worker thread, one request per
// message, nothing else. Slots, per-design coalescing and build deadlines
// belong to `CanvasBuilds` (Task 3b), which owns this client.
//
// A thread is enough isolation because the compiler never executes design
// source. Its one hazard is esbuild's service process: only the thread's own
// loop can reap it, so a graceful shutdown waits for the service to exit
// (compilerWorker.ts). A thread that crashed or outlived its grace is ended by
// force, and the service it leaves exits on its closed stdin but stays
// <defunct> until the sidecar exits.

import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ownedEsbuildBinary } from './canvasRuntime.js';
import { canvasError, storageFailure } from './canvasError.js';
import type { ModuleDeclarations } from './compilerModules.js';
import { compilerResponse } from './compilerResponse.js';
import type { DesignSystem } from './designSystems.js';
import type {
  PropPick,
  CanvasDiagnostic,
  DesignSystemAdherence,
  DesignSystemRef,
  ElementEdit,
  SourceElement,
  SourceOutline,
  SourceFiles,
} from '@droidex/protocol';
import type { CatalogEntry, KitFailure } from './kitCatalog.js';

/** One frame revision's compile. */
export interface DesignCompileInput {
  kind: 'design';
  designId: string;
  revisionId: string;
  /** The owning lifecycle generation, carried back so a result can be pinned. */
  generation: number;
  files: SourceFiles;
  designSystem: DesignSystemRef;
  /** The canvas's rule at the time the build started. */
  designSystemAdherence: DesignSystemAdherence;
}

/** One example under a kit, saved or not: no revision to select in, no kit to be held to. */
export interface KitPreviewCompileInput {
  kind: 'kitPreview';
  kit: Pick<DesignSystem, 'files' | 'sections'>;
  mode: DesignSystemRef['mode'];
  /** The example's source, compiled as the entry of a one-file design. */
  example: string;
}

/** One entry of a saved kit's catalog alone on a page, with the options picked for its props written on it. */
export interface KitEntryCompileInput {
  kind: 'kitEntry';
  kit: KitPreviewCompileInput['kit'];
  mode: DesignSystemRef['mode'];
  entry: CatalogEntry;
  picks: readonly PropPick[];
}

export type CompileInput = DesignCompileInput | KitPreviewCompileInput | KitEntryCompileInput;

export interface CompiledDesign {
  /** sha256 of `html`, so identical input names one artifact. */
  artifactId: string;
  /** A self-contained preview document: inline stylesheet, inline bundle. */
  html: string;
  /** Warnings that accompany a usable artifact; errors arrive as a rejection. */
  diagnostics: CanvasDiagnostic[];
  /** Revision-scoped sites mapped to canonical source for selection and edits. */
  elements: SourceElement[];
  /** What the design's root renders, as written, for the layers panel. */
  outline: SourceOutline;
}

/** The design's own source is wrong. Its diagnostics are safe to show. */
export class CompileFailedError extends Error {
  constructor(readonly diagnostics: CanvasDiagnostic[]) {
    super('The design could not be compiled.');
    this.name = 'CompileFailedError';
  }
}

/** The caller abandoned the compile. Expected, and never a build failure. */
export class CompileCancelledError extends Error {
  constructor() {
    super('The design compile was cancelled.');
    this.name = 'CompileCancelledError';
  }
}

/**
 * Why a compiler could not answer, which decides what a user can do about it. A
 * damaged runtime is not something a restart repairs, and the two cases must
 * not be told apart by matching text.
 */
export type CompilerUnavailableReason = 'damaged-runtime' | 'lost-compiler';

/** The worker died, was terminated, or refused the runtime it was given. */
export class CompilerUnavailableError extends Error {
  constructor(
    readonly reason: CompilerUnavailableReason,
    message: string,
  ) {
    super(message);
    this.name = 'CompilerUnavailableError';
  }
}

export type CompilerRequest =
  | { type: 'compile'; requestId: number; input: CompileInput }
  | {
      type: 'edit';
      requestId: number;
      files: SourceFiles;
      elements: SourceElement[];
      edit: ElementEdit;
      designSystem: DesignSystemRef;
    }
  | { type: 'readModules'; requestId: number; sources: string[] }
  | { type: 'writePicks'; requestId: number; entry: CatalogEntry; picks: readonly PropPick[] }
  | { type: 'checkCatalog'; requestId: number; kit: KitPreviewCompileInput['kit'] }
  | { type: 'checkAdherence'; requestId: number; files: SourceFiles; kit: DesignSystem }
  | { type: 'cancel'; requestId: number }
  | { type: 'shutdown'; requestId: number };

/** The files an edit changed, and the nodeId of the row a layer edit lands on in them (null for any other edit). */
export interface EditedSource {
  files: SourceFiles;
  landed: string | null;
}

export type EditFailureCode =
  | 'stale_reference'
  | 'ambiguous_element'
  | 'invalid_source'
  | 'invalid_edit'
  | 'unsupported_edit';

export type CompilerResponse =
  | { requestId: number; status: 'ready'; design: CompiledDesign }
  | ({ requestId: number; status: 'edited' } & EditedSource)
  | { requestId: number; status: 'edit_failed'; code: EditFailureCode; message: string }
  | { requestId: number; status: 'modules'; modules: ModuleDeclarations[] }
  | { requestId: number; status: 'picked'; jsx: string }
  | { requestId: number; status: 'catalogChecked'; failures: KitFailure[] }
  | { requestId: number; status: 'adherenceChecked'; diagnostics: CanvasDiagnostic[] }
  | { requestId: number; status: 'failed'; diagnostics: CanvasDiagnostic[] }
  | { requestId: number; status: 'cancelled' }
  | {
      requestId: number;
      status: 'unavailable';
      reason: CompilerUnavailableReason;
      message: string;
    }
  | { requestId: number; status: 'stopped' };

interface PendingRequest {
  /** Answers the caller from the compiler's reply to this request. */
  answer(response: CompilerResponse): void;
  reject(error: Error): void;
  release(): void;
}

/** A request's own answer from a reply, or undefined for one every request shares. */
type ReadReply<T> = (response: CompilerResponse) => T | Error | undefined;

// The only two things a user can do about a compiler that cannot answer, and
// the only text safe to show: a worker's own failure carries module paths.
// `canvasBuildFailures.ts` picks between them by the reason, never by matching.
export const COMPILER_UNAVAILABLE = 'The Canvas compiler is unavailable; restart DROIDEX.';
export const RUNTIME_UNAVAILABLE =
  'The design compiler is not installed correctly. Reinstall DROIDEX.';

export class CompilerWorker {
  private compiler: Worker | null = null;
  private readonly pending = new Map<number, PendingRequest>();
  private retiring: Promise<void> | null = null;
  private termination: Promise<void> | null = null;
  private nextRequestId = 1;

  /**
   * Compiles one revision. Rejects with `CompileFailedError` when the source is
   * wrong, `CompileCancelledError` when `signal` aborts, and
   * `CompilerUnavailableError` when the worker dies under the call.
   */
  compile(input: CompileInput, signal: AbortSignal): Promise<CompiledDesign> {
    return this.request<CompiledDesign>(
      signal,
      (requestId) => ({ type: 'compile', requestId, input }),
      (response) => {
        if (response.status === 'ready') return response.design;
        if (response.status === 'failed') return new CompileFailedError(response.diagnostics);
        return undefined;
      },
    );
  }

  /** Applies one direct edit in the parser-owning thread. */
  edit(
    files: SourceFiles,
    elements: SourceElement[],
    edit: ElementEdit,
    designSystem: DesignSystemRef,
    signal: AbortSignal,
  ): Promise<EditedSource> {
    return this.request<EditedSource>(
      signal,
      (requestId) => ({ type: 'edit', requestId, files, elements, edit, designSystem }),
      (response) => {
        if (response.status === 'edited') return { files: response.files, landed: response.landed };
        if (response.status === 'edit_failed') return canvasError(response.code, response.message);
        return undefined;
      },
    );
  }

  /** What each of `sources` imports and exports, read by the parser-owning thread. */
  readModules(sources: string[], signal: AbortSignal): Promise<ModuleDeclarations[]> {
    return this.request(
      signal,
      (requestId) => ({ type: 'readModules', requestId, sources }),
      (response) => (response.status === 'modules' ? response.modules : undefined),
    );
  }

  /** The entry's JSX with `picks` written on it, by the parser-owning thread; refused as invalid input. */
  writePicks(
    entry: CatalogEntry,
    picks: readonly PropPick[],
    signal: AbortSignal,
  ): Promise<string> {
    return this.request<string>(
      signal,
      (requestId) => ({ type: 'writePicks', requestId, entry, picks }),
      (response) => {
        if (response.status === 'picked') return response.jsx;
        if (response.status === 'edit_failed')
          return canvasError('invalid_input', response.message);
        return undefined;
      },
    );
  }

  /** Why the kit's catalog is unusable, or each entry that does not stand alone or build. */
  checkCatalog(kit: KitPreviewCompileInput['kit'], signal: AbortSignal): Promise<KitFailure[]> {
    return this.request(
      signal,
      (requestId) => ({ type: 'checkCatalog', requestId, kit }),
      (response) => (response.status === 'catalogChecked' ? response.failures : undefined),
    );
  }

  /** What holding `files` to `kit` under the guide rule finds. */
  checkAdherence(
    files: SourceFiles,
    kit: DesignSystem,
    signal: AbortSignal,
  ): Promise<CanvasDiagnostic[]> {
    return this.request(
      signal,
      (requestId) => ({ type: 'checkAdherence', requestId, files, kit }),
      (response) => (response.status === 'adherenceChecked' ? response.diagnostics : undefined),
    );
  }

  /** Controls whether an idle worker keeps the Node event loop alive. */
  setReferenced(referenced: boolean): void {
    if (!this.compiler) return;
    if (referenced) this.compiler.ref();
    else this.compiler.unref();
  }

  /** Final: rejects all requests, refuses new ones, and awaits the owned thread's exit. */
  terminate(): Promise<void> {
    if (this.termination !== null) return this.termination;
    const compiler = this.compiler;
    this.compiler = null;
    this.termination =
      this.retiring ??
      (compiler === null ? Promise.resolve() : stopCompilerThread(compiler, this.nextRequestId++));
    this.failAll(new CompilerUnavailableError('lost-compiler', COMPILER_UNAVAILABLE));
    return this.termination;
  }

  private request<T>(
    signal: AbortSignal,
    message: (requestId: number) => CompilerRequest,
    read: ReadReply<T>,
  ): Promise<T> {
    if (this.termination !== null)
      return Promise.reject(new CompilerUnavailableError('lost-compiler', COMPILER_UNAVAILABLE));
    if (signal.aborted) return Promise.reject(new CompileCancelledError());
    if (this.retiring !== null)
      return this.retiring.then(() => this.request(signal, message, read));

    const requestId = this.nextRequestId++;
    const compiler = this.liveCompiler();
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        // The compiler checks its own signal between stages, but the caller is
        // answered now rather than waiting for work it no longer wants.
        this.settle(requestId, () => {
          reject(new CompileCancelledError());
        });
        compiler.postMessage({ type: 'cancel', requestId } satisfies CompilerRequest);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(requestId, {
        answer: (response) => {
          const answer = read(response);
          if (answer === undefined) reject(sharedOutcome(response));
          else if (answer instanceof Error) reject(answer);
          else resolve(answer);
        },
        reject,
        release: () => {
          signal.removeEventListener('abort', onAbort);
        },
      });
      compiler.postMessage(message(requestId));
    });
  }

  /**
   * The running compiler, started on first use and replaced after a crash so
   * one bad revision cannot disable the compiler for the session.
   */
  private liveCompiler(): Worker {
    if (this.compiler) return this.compiler;
    // The parent may run under a loader; the compiler entry picks its own.
    const compiler = new Worker(compilerEntryPath(), { env: compilerEnv(), execArgv: [] });
    compiler.on('message', (message: unknown) => {
      const response = compilerResponse(message);
      // A reply that is not one of the compiler's own answers is the compiler
      // failing, not a result to pass on, so it is treated exactly like a
      // crash: this job and every other in flight fail, the thread is ended,
      // and the next build starts a replacement.
      if (response === null) {
        this.loseCompiler(compiler, new Error('The compiler sent a reply it does not define.'));
        return;
      }
      if (response.status === 'stopped') return;
      this.settle(response.requestId, (call) => {
        call.answer(response);
      });
    });
    compiler.on('messageerror', (error: Error) => {
      this.loseCompiler(compiler, error);
    });
    compiler.on('error', (error: Error) => {
      this.loseCompiler(compiler, error);
    });
    compiler.on('exit', (code) => {
      if (this.compiler !== compiler || this.retiring !== null) return;
      this.compiler = null;
      console.error(
        'Canvas compiler lost:',
        new Error(`The compiler exited with code ${String(code)}.`),
      );
      this.failAll(new CompilerUnavailableError('lost-compiler', COMPILER_UNAVAILABLE));
    });
    this.compiler = compiler;
    return compiler;
  }

  /** The cause goes to the sidecar log; the caller learns only what to do. */
  private loseCompiler(compiler: Worker, cause: Error): void {
    if (this.compiler !== compiler || this.retiring !== null) return;
    console.error('Canvas compiler lost:', cause);
    const ending = stopCompilerThread(compiler, this.nextRequestId++);
    this.retiring = ending;
    this.failAll(new CompilerUnavailableError('lost-compiler', COMPILER_UNAVAILABLE));
    void ending.then(() => {
      if (this.compiler === compiler) this.compiler = null;
      if (this.retiring === ending) this.retiring = null;
    });
  }

  private failAll(error: Error): void {
    for (const requestId of [...this.pending.keys()]) {
      this.settle(requestId, (call) => {
        call.reject(error);
      });
    }
  }

  /** Settles a request exactly once; a later answer for it is dropped. */
  private settle(requestId: number, finish: (call: PendingRequest) => void): void {
    const call = this.pending.get(requestId);
    if (!call) return;
    this.pending.delete(requestId);
    call.release();
    finish(call);
  }
}

// Keep one warm idle worker across back-to-back edits, module reads, pick
// writes, and adherence checks while giving concurrent calls separate workers and
// terminating aborted or failed workers immediately.
const ONE_SHOT_IDLE_MS = 5_000;
let idleOneShot: { worker: CompilerWorker; timer: NodeJS.Timeout } | null = null;

function takeIdleOneShot(): CompilerWorker {
  if (idleOneShot === null) return new CompilerWorker();
  clearTimeout(idleOneShot.timer);
  const { worker } = idleOneShot;
  idleOneShot = null;
  return worker;
}

function parkIdleOneShot(worker: CompilerWorker): boolean {
  if (idleOneShot !== null) return false;
  worker.setReferenced(false);
  const timer = setTimeout(() => {
    if (idleOneShot?.worker === worker) {
      idleOneShot = null;
      void worker.terminate();
    }
  }, ONE_SHOT_IDLE_MS);
  timer.unref();
  idleOneShot = { worker, timer };
  return true;
}

async function withOneShotCompiler<T>(
  run: (compiler: CompilerWorker) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const worker = takeIdleOneShot();
  worker.setReferenced(true);
  let reusable = false;
  try {
    const result = await run(worker);
    reusable = !signal?.aborted;
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof CompilerUnavailableError) throw storageFailure(error.message, error);
    throw error;
  } finally {
    if (!reusable || !parkIdleOneShot(worker)) {
      void worker.terminate();
    }
  }
}

/** Applies one direct edit; throws `CompileCancelledError` when `signal` aborts. */
export function editSource(
  files: SourceFiles,
  elements: SourceElement[],
  edit: ElementEdit,
  designSystem: DesignSystemRef,
  signal: AbortSignal,
): Promise<EditedSource> {
  return withOneShotCompiler((compiler) =>
    compiler.edit(files, elements, edit, designSystem, signal),
  );
}

/** What each of `sources` imports and exports, read in the parser-owning compiler thread. */
export function readModules(
  sources: string[],
  signal?: AbortSignal,
): Promise<ModuleDeclarations[]> {
  return withOneShotCompiler(
    (compiler) => compiler.readModules(sources, signal ?? new AbortController().signal),
    signal,
  );
}

/** The entry's JSX with `picks` written on it, by the parser-owning compiler thread. */
export async function entryWithPicks(
  entry: CatalogEntry,
  picks: readonly PropPick[],
): Promise<string> {
  if (picks.length === 0) return entry.jsx;
  return withOneShotCompiler((compiler) =>
    compiler.writePicks(entry, picks, new AbortController().signal),
  );
}

/** What holding `files` to `kit` under the guide rule finds, checked in the compiler thread. */
export function checkAdherence(files: SourceFiles, kit: DesignSystem): Promise<CanvasDiagnostic[]> {
  return withOneShotCompiler((compiler) =>
    compiler.checkAdherence(files, kit, new AbortController().signal),
  );
}

/** What a cancelled or unavailable reply means to any request, and any other reply to this one. */
function sharedOutcome(response: CompilerResponse): Error {
  if (response.status === 'cancelled') return new CompileCancelledError();
  // Already a curated recovery message from the sidecar's own storage
  // boundary, which never carries a path (spec §8).
  if (response.status === 'unavailable')
    return new CompilerUnavailableError(response.reason, response.message);
  return new CompilerUnavailableError('lost-compiler', COMPILER_UNAVAILABLE);
}

/**
 * The compiler thread's own copy of the environment, which esbuild's service
 * inherits. A packaged app owns its esbuild binary; a checkout lets esbuild
 * find its own.
 */
function compilerEnv(): NodeJS.ProcessEnv {
  const binary = ownedEsbuildBinary();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(binary === null ? {} : { ESBUILD_BINARY_PATH: binary }),
  };
  // NODE_PATH would let a module from outside the owned runtime resolve in the
  // compiler, a worker reads NODE_OPTIONS from its env and would preload what it
  // names, and the export token is nothing the compiler needs.
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  delete env.CANVAS_EXPORT_TOKEN;
  return env;
}

const SHUTDOWN_GRACE_MS = 2_000;

/**
 * Asks the compiler to stop its service and end, and ends it by force once the
 * grace runs out. Settles only on the thread's exit: a shutdown request or a
 * `terminate()` call does not end ownership of a running compiler.
 */
function stopCompilerThread(compiler: Worker, requestId: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const grace = setTimeout(() => void compiler.terminate(), SHUTDOWN_GRACE_MS);
    grace.unref();
    compiler.once('exit', () => {
      clearTimeout(grace);
      resolve();
    });
    compiler.postMessage({ type: 'shutdown', requestId } satisfies CompilerRequest);
  });
}

// The loader registers tsx and imports the TypeScript entry in development; the
// built sidecar starts the bundled worker at `dist/compilerWorker.mjs` even when
// esbuild code-splitting places this module inside `dist/chunks/`.
function compilerEntryPath(): string {
  if (import.meta.url.endsWith('.ts')) {
    return fileURLToPath(new URL('./compilerWorkerLoader.mjs', import.meta.url));
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const distDir = basename(moduleDir) === 'chunks' ? dirname(moduleDir) : moduleDir;
  return join(distDir, 'compilerWorker.mjs');
}
