import type { CanvasWorkspace } from './CanvasWorkspace.js';
import { CanvasBuildCache } from './canvasBuildCache.js';
import { canvasError, CanvasCommandError } from './canvasError.js';
import type { CanvasFiles } from './canvasFiles.js';
import type { CanvasHeads } from './canvasHeads.js';
import { requireDesign, type CanvasManifest } from './canvasManifest.js';
import type { RevisionMetadata } from './canvasRevisionMetadata.js';
import type { RevisionPage, RevisionSummary, SourceFiles } from '@droidex/protocol';

/** A commit-index entry and its place among the design's revisions, counted from 1. */
interface VersionedRecord {
  record: CanvasManifest['revisions'][number];
  version: number;
}

/** Reads the canonical commit index and source; it owns no separate history state. */
export class CanvasRevisionHistory {
  private readonly cache: CanvasBuildCache;

  constructor(
    private readonly workspace: CanvasWorkspace,
    private readonly heads: CanvasHeads,
    private readonly files: CanvasFiles,
  ) {
    this.cache = new CanvasBuildCache(files);
  }

  async listRevisions(
    canvasId: string,
    designId: string,
    page: RevisionPage,
  ): Promise<RevisionSummary[]> {
    const manifest = this.manifest(canvasId);
    const design = requireDesign(manifest, designId);
    const history = manifest.revisions.filter((record) => record.designId === designId);
    const versions: VersionedRecord[] = [];
    for (let index = history.length - 1; index >= 0 && versions.length < page.limit; index -= 1) {
      const record = history[index];
      if (page.before !== undefined && record.sequence >= page.before) continue;
      versions.push({ record, version: index + 1 });
    }
    // An unreadable cache holds nothing to show; the heads rebuild it.
    const outputs = await this.files.listBuildOutputs(canvasId).catch(() => new Set<string>());
    return Promise.all(
      versions.map((entry) => this.summary(canvasId, design.revisionId, entry, outputs)),
    );
  }

  /** Only revisions in the commit index; a staged tree that never committed is refused. */
  async readRevisionFiles(
    canvasId: string,
    designId: string,
    revisionId: string,
  ): Promise<SourceFiles> {
    this.requireRevision(canvasId, designId, revisionId);
    return this.workspace.readFiles(canvasId, { designId, revisionId });
  }

  async readRevisionMetadata(canvasId: string, designId: string, revisionId: string) {
    this.requireRevision(canvasId, designId, revisionId);
    return this.files.readRevisionMetadata(canvasId, { designId, revisionId });
  }

  /** A revision whose saved metadata cannot be read is listed as damaged, not dropped. */
  private async summary(
    canvasId: string,
    headRevisionId: string | null,
    { record, version }: VersionedRecord,
    outputs: ReadonlySet<string>,
  ): Promise<RevisionSummary> {
    const commit = {
      revisionId: record.revisionId,
      version,
      sequence: record.sequence,
      author: { ...record.author },
      mutationKind: record.mutationKind,
    };
    let metadata: RevisionMetadata;
    try {
      metadata = await this.files.readRevisionMetadata(canvasId, record);
    } catch (error) {
      if (error instanceof CanvasCommandError) return { ...commit, state: 'damaged' };
      throw error;
    }
    const { designId, revisionId } = record;
    const result = await this.cache.revisionResult(canvasId, designId, revisionId, outputs);
    // Only the head is ever built, so an older revision without a result stays unbuilt.
    const pending = revisionId === headRevisionId ? 'building' : 'unbuilt';
    return {
      ...commit,
      state: 'saved',
      createdAt: metadata.createdAt,
      designSystem: metadata.designSystem,
      buildStatus: result ?? pending,
    };
  }

  private manifest(canvasId: string): CanvasManifest {
    const manifest = this.heads.find(canvasId);
    if (!manifest) throw canvasError('not_found', 'That canvas is not available.');
    return manifest;
  }

  private requireRevision(canvasId: string, designId: string, revisionId: string): void {
    const manifest = this.manifest(canvasId);
    requireDesign(manifest, designId);
    if (
      !manifest.revisions.some(
        (record) => record.designId === designId && record.revisionId === revisionId,
      )
    )
      throw canvasError('invalid_input', 'That revision is not in this design’s saved history.');
  }
}
