// The Canvas MCP suite's harness: a real workspace and turn leases behind one
// chat's Canvas tools, compilers that answer at once, and a stand-in pane that
// reports what each ready preview did.

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { CanvasBuilds } from '../canvas/CanvasBuilds.js';
import type { AgentAnnotation } from '../canvas/canvasAnnotationReport.js';
import type { CanvasCapture } from '../canvas/canvasCaptures.js';
import { canvasError } from '../canvas/canvasError.js';
import type { CanvasFileSystem } from '../canvas/canvasFiles.js';
import type { ImportProjectImage } from '../canvas/desktopImageChannel.js';
import { createCanvasMcpServer } from '../canvas/canvasMcpServer.js';
import { CanvasScopes } from '../canvas/canvasScopes.js';
import { CanvasTurns } from '../canvas/canvasTurnContext.js';
import { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import {
  CompileFailedError,
  type DesignCompileInput,
  type KitPreviewCompileInput,
} from '../canvas/compiler.js';
import { checkDesignSystemAdherence } from '../canvas/designSystemAdherence.js';
import { readDesignSystem } from '../canvas/designSystems.js';
import { KitPreviews } from '../canvas/kitPreviews.js';
import { SourceElementError } from '../canvas/sourceElementError.js';
import { instrumentSource } from '../canvas/sourceElements.js';
import { storage } from './canvasBuildSupport.js';

/** No renderer page answers a screenshot here, so capture is always refused. */
export const noRenderer: CanvasCapture = () =>
  Promise.reject(canvasError('capture_unavailable', 'No renderer page answers in this suite.'));

export interface Reply {
  ok: boolean;
  code?: string;
  message?: string;
  next?: string;
  pinned?: { designs: { designId: string }[] };
  canvasId?: string;
  chatAttached?: true;
  created?: { canvasId: string; frames: { designId: string; revisionId: string | null }[] };
  receipt?: { revisionId: string };
  change?: { sequence: number };
  element?: { elementId: string; line: number; endLine: number; source: string };
  frames?: { designId: string; build?: { status: string } }[];
  files?: Record<string, string>;
  paths?: string[];
  removedDesignIds?: string[];
  systems?: { id: string; version: number; proposal: boolean }[];
  status?: string;
  ref?: { id: string; version: number };
  entries?: { name: string; jsx: string }[];
  id?: string;
  baseVersion?: number;
  latestVersion?: number;
  diagnostics?: { file?: string; line?: number }[];
  designSystem?: { primitives: string[] };
  designSystemAdherence?: string;
  annotationsVersion?: number;
  annotations?: AgentAnnotation[];
  build?: {
    status: string;
    diagnostics?: { file?: string; line?: number }[];
    errors?: string[];
    rendered?: boolean;
    designSystem?: { diagnostics: { code: string }[]; next: string };
    next?: string;
  };
}

export async function harness(
  t: TestContext,
  fs?: CanvasFileSystem,
  capture?: CanvasCapture,
  projectFolder: () => string | null = () => null,
  importImage: ImportProjectImage = () =>
    Promise.reject(canvasError('storage_failed', 'No desktop app imports images in this suite.')),
) {
  const scopes = new CanvasScopes();
  const turns = new CanvasTurns(scopes, (id) => workspace.attachedCanvasId(id));
  const store = await storage(t);
  const builds = answeringBuilds();
  const kits = answeringKits();
  const workspace = await CanvasWorkspace.open(store.root, builds, {
    fs,
    isChatKnown: () => true,
    isScopeActive: (id) => scopes.isScopeActive(id),
    bindScopeCanvas: (id, canvasId) => {
      scopes.bindScopeCanvas(id, canvasId);
    },
  });
  store.closing.push(async () => {
    await builds.close();
    await kits.close();
    await workspace.close();
  });
  // The open pane: it starts a preview of every build that lands and, a turn of
  // the event loop later, says what the design did.
  workspace.changes.subscribe((change) => {
    for (const { designId, build } of change.builds) {
      if (build.status !== 'ready') continue;
      const ran = { designId, revisionId: build.revisionId };
      workspace.previews.record(change.canvasId, { ...ran, outcome: 'loading', errors: [] });
      const throws = build.artifactId.startsWith('throws');
      setImmediate(() => {
        workspace.previews.record(change.canvasId, {
          ...ran,
          outcome: throws ? 'failed' : 'rendered',
          errors: throws ? ['total is not defined'] : [],
        });
      });
    }
  });
  const server = createCanvasMcpServer(
    () => Promise.resolve(workspace),
    turns,
    capture ?? noRenderer,
    kits,
    () => 'chat-one',
    projectFolder,
    importImage,
  );
  const call = async (name: string, input: Record<string, unknown>): Promise<Reply> => {
    const target = server.tools.find((entry) => entry.name === name);
    assert.ok(target, name);
    const [content] = toolContent(await target.handler(input));
    assert.equal(content.type, 'text');
    return JSON.parse(content.text ?? '') as Reply;
  };
  return { scopes, turns, workspace, kits, server, call };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

/**
 * A harness whose chat is in a turn that opened with canvas_read, as every turn
 * does, and that turn's lease, as Claude's hook names it on every call.
 */
export async function openTurn(t: TestContext, projectFolder?: () => string | null) {
  const h = await harness(t, undefined, undefined, projectFolder);
  h.turns.beginTurn('chat-one', undefined);
  assert.equal((await h.call('canvas_read', {})).ok, true);
  return { ...h, scopeId: h.turns.activeScope('chat-one')?.scopeId };
}

/**
 * A compiler that answers at once, because canvas_write waits for its build:
 * every design builds under the real kit rule, except one whose main.tsx names
 * `BROKEN`. One that names `THROWS` builds an artifact the stand-in pane below
 * cannot render.
 */
function answeringBuilds(): CanvasBuilds {
  const compile = async (input: DesignCompileInput) => {
    const main = input.files['main.tsx'] ?? '';
    if (main.includes('BROKEN'))
      throw new CompileFailedError([
        { code: 'syntax_error', message: 'Unexpected token', file: 'main.tsx', line: 3 },
      ]);
    const system = await readDesignSystem(input.designSystem);
    const kit = checkDesignSystemAdherence(input.files, system, input.designSystemAdherence);
    if (kit.status === 'failed') throw new CompileFailedError(kit.diagnostics);
    const artifactId = `${main.includes('THROWS') ? 'throws' : 'renders'}-${input.revisionId}`;
    const { elements, outline } = instrumented(input);
    return { artifactId, html: '<html></html>', diagnostics: kit.diagnostics, elements, outline };
  };
  return new CanvasBuilds({
    compiler: () => ({ compile, terminate: () => Promise.resolve() }),
    deadline: () => () => undefined,
  });
}

/** The element map and outline, or the syntax failure the real compiler reports for unparsable source. */
function instrumented(input: DesignCompileInput) {
  try {
    return instrumentSource(input.files, input.revisionId);
  } catch (error) {
    if (!(error instanceof SourceElementError) || error.code === 'selection_limit') throw error;
    const { message, file, line, column } = error;
    throw new CompileFailedError([{ code: 'syntax_error', message, file, line, column }]);
  }
}

/** Kit examples build at once, except one that names `BROKEN`. */
function answeringKits(): KitPreviews {
  const compile = ({ example }: KitPreviewCompileInput) => {
    if (example.includes('BROKEN'))
      return Promise.reject(
        new CompileFailedError([
          { code: 'syntax_error', message: 'Unexpected token', file: 'main.tsx', line: 2 },
        ]),
      );
    return Promise.resolve({
      artifactId: 'kit',
      html: '<html></html>',
      diagnostics: [],
      elements: [],
      outline: { nodes: [], truncated: false },
    });
  };
  return new KitPreviews({
    compiler: () => ({
      compile: (input) => compile(input as KitPreviewCompileInput),
      checkCatalog: () => Promise.resolve([]),
      terminate: () => Promise.resolve(),
    }),
    deadline: () => () => undefined,
  });
}

export function toolContent(result: unknown): { type: string; text?: string }[] {
  if (typeof result === 'string') return [{ type: 'text', text: result }];
  assert.ok(result && typeof result === 'object' && 'content' in result);
  return result.content as { type: string; text?: string }[];
}
