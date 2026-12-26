import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { canvasRoot } from '../testing/canvasStorageSupport.js';
import { CanvasFiles } from './canvasFiles.js';
import { REVISION_METADATA_VERSION } from './canvasRevisionMetadata.js';
import { stageRevision } from './canvasFrames.js';
import type { SourceFiles } from '@droidex/protocol';

const designSystem = { id: 'droidex', version: 1, mode: 'light' } as const;
const revision = { designId: 'dsg_hey', revisionId: 'rev_01' };
const source = {
  designId: revision.designId,
  name: 'Hey',
  rect: { x: 0, y: 0, width: 720, height: 720 },
  layoutVersion: 0,
  manifestVersion: 0,
  revisionId: revision.revisionId,
  lastWorkingRevisionId: null,
  designSystem,
};

async function withRevision(t: TestContext): Promise<CanvasFiles> {
  const files = new CanvasFiles(await canvasRoot(t));
  await files.createRoot();
  await files.publishRevision(
    'cv_01',
    {
      version: REVISION_METADATA_VERSION,
      ...revision,
      parentRevisionId: null,
      designSystem,
      createdAt: 1_767_225_600_000,
    },
    new Map([['main.tsx', 'export default () => null;\n']]),
  );
  return files;
}

test('one write renames a file by case alone', async (t) => {
  const files = await withRevision(t);
  const write = (revisionId: string, sources: SourceFiles, deletedPaths: string[]) =>
    stageRevision(
      files,
      'cv_01',
      { ...source, revisionId },
      {
        mutationId: `write-${revisionId}`,
        designId: source.designId,
        expectedRevisionId: revisionId,
        files: sources,
        deletedPaths,
      },
      {},
    );
  const added = await write(revision.revisionId, { 'card.tsx': 'card' }, []);
  const renamed = await write(added.revisionId, { 'Card.tsx': 'card' }, ['card.tsx']);
  const tree = await files.readRevision('cv_01', { ...revision, revisionId: renamed.revisionId });
  assert.deepEqual([...tree.keys()].sort(), ['Card.tsx', 'main.tsx']);
});
