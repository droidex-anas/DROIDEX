import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADHERENCE_CODES,
  CODE_QUALITY_CODES,
} from '../../../sidecar/src/canvas/canvasDiagnostics.js';
import { blockedByStrictRule, isAdherenceDiagnostic } from './designSystemRule';

test('the renderer reads the sidecar’s kit findings, and nothing else, as kit notes or a strict failure', () => {
  for (const code of Object.values(ADHERENCE_CODES))
    assert.equal(isAdherenceDiagnostic({ code, message: '' }), true, code);
  for (const code of Object.values(CODE_QUALITY_CODES))
    assert.equal(isAdherenceDiagnostic({ code, message: '' }), false, code);
  assert.equal(blockedByStrictRule([{ code: 'tsx_error', message: '' }]), false);
});
