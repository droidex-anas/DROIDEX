import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADHERENCE_CODES,
  CODE_QUALITY_CODES,
} from '../../../sidecar/src/canvas/canvasDiagnostics.js';
import {
  blockedByStrictRule,
  isAdherenceDiagnostic,
  kitNotesLabel,
  kitNotesSummary,
} from './designSystemRule';
import type { CanvasDiagnostic } from '@droidex/protocol';

function note(index: number): CanvasDiagnostic {
  return {
    code: ADHERENCE_CODES.color,
    message: `#${String(index)}00 is a hard-coded colour.`,
    file: 'main.tsx',
    line: index,
  };
}

test('the renderer reads the sidecar’s kit findings, and nothing else, as kit notes or a strict failure', () => {
  for (const code of Object.values(ADHERENCE_CODES))
    assert.equal(isAdherenceDiagnostic({ code, message: '' }), true, code);
  for (const code of Object.values(CODE_QUALITY_CODES))
    assert.equal(isAdherenceDiagnostic({ code, message: '' }), false, code);
  assert.equal(blockedByStrictRule([{ code: 'tsx_error', message: '' }]), false);
});

test('the badge counts the notes and its tooltip names the first three', () => {
  assert.equal(kitNotesLabel([note(1)]), '1 kit note');
  assert.equal(kitNotesLabel([note(1), note(2), note(3)]), '3 kit notes');
  assert.equal(
    kitNotesSummary([1, 2, 3, 4, 5].map(note)),
    [
      '#100 is a hard-coded colour.',
      '#200 is a hard-coded colour.',
      '#300 is a hard-coded colour.',
      '+2 more',
    ].join('\n'),
  );
  assert.equal(kitNotesSummary([note(1)]), '#100 is a hard-coded colour.');
});
