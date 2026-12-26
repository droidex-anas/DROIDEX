import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { openTurn } from '../testing/canvasMcpSupport.js';
import { pinScratchProfile } from '../testing/canvasStorageSupport.js';
import { KitBuildError, saveKit } from './canvasMcpDesignSystemSave.js';
import { stopCanvasRuntime } from './canvasRuntime.js';
import { readProposal } from './designSystemProposals.js';
import { listDesignSystemVersions, saveDesignSystem, type DesignSystem } from './designSystems.js';
import { catalogFile, KIT_CATALOG_FILE } from './kitCatalog.js';
import { KitPreviews } from './kitPreviews.js';
import { SAMPLE_KIT } from '../testing/sampleKit.js';

pinScratchProfile();
after(() => stopCanvasRuntime());

const accent = { set: 'token', name: '--ds-accent', value: '#c2410c' };

function tokenValue(sections: DesignSystem['sections'], name: string) {
  for (const section of sections)
    for (const item of section.items)
      if (item.kind === 'group') {
        const token = item.tokens.find((entry) => entry.name === name);
        if (token) return 'value' in token ? token.value : token;
      }
  return undefined;
}

test('a change to a user kit becomes its proposal, and the kit keeps its version', async (t) => {
  const { call } = await openTurn(t);
  await saveDesignSystem(
    { ...SAMPLE_KIT, id: 'studio' },
    { mutationId: 'studio-v1', baseVersion: null, savedBy: { actor: 'user' } },
  );
  const proposed = await call('design_system_save', {
    mutationId: 'tweak',
    kit: { id: 'studio', baseVersion: 1 },
    changes: [accent],
  });
  assert.deepEqual(
    { status: proposed.status, id: proposed.id, baseVersion: proposed.baseVersion },
    { status: 'proposed', id: 'studio', baseVersion: 1 },
  );
  assert.match(proposed.message ?? '', /keep using version 1 until they accept it/);
  assert.equal(
    tokenValue((await readProposal('studio'))?.sections ?? [], '--ds-accent'),
    '#c2410c',
  );
  assert.deepEqual(
    (await listDesignSystemVersions('studio')).map((entry) => entry.version),
    [1],
  );
  const listed = await call('design_system_read', { view: 'list' });
  assert.equal(listed.systems?.find((system) => system.id === 'studio')?.proposal, true);
});

test('a catalog entry that closes its wrapper refuses the save by name, and nothing is saved', async (t) => {
  const kits = new KitPreviews();
  t.after(() => kits.close());
  const escape = {
    name: 'Escape',
    module: null,
    uses: [],
    icons: [],
    jsx: '<div />\n)}\n</>\n);\n}\nimport { useState } from "react";\nexport const injected = 42;\nfunction Tail() {return (<>\n{(null',
    note: null,
  };
  const save = saveKit(
    {
      mutationId: 'escape',
      kit: { id: 'escape', from: 'blank' },
      name: 'Escape',
      files: { [KIT_CATALOG_FILE]: catalogFile([escape]) },
    },
    { appSessionId: 'chat-one', kits, projectFolder: () => null, beforePublish: () => undefined },
  );
  await assert.rejects(save, (error) => {
    assert.ok(error instanceof KitBuildError);
    assert.match(error.diagnostics[0].message, /^catalog\.json, Escape: /);
    return true;
  });
  assert.deepEqual(await listDesignSystemVersions('escape'), []);
});
