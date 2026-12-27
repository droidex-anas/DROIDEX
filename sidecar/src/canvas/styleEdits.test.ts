import assert from 'node:assert/strict';
import test from 'node:test';
import { STARTER_TOKENS } from './presets/starter.js';
import { SourceElementError } from './sourceElementError.js';
import { resolveStyleChange } from './styleEdits.js';

const KIT = STARTER_TOKENS.light;
type Change = Parameters<typeof resolveStyleChange>[0];

function refusal(change: Change, tokens: Record<string, string> = KIT): SourceElementError {
  try {
    resolveStyleChange(change, tokens);
  } catch (error) {
    assert.ok(error instanceof SourceElementError);
    return error;
  }
  assert.fail(`${change.property}: ${change.value} was accepted`);
}

test('a token outside the property family and a value it cannot take are invalid edits', () => {
  for (const change of [
    { property: 'padding', value: '--ds-accent' },
    { property: 'padding', value: '--ds-space-9' },
    { property: 'color', value: '--ds-space-2' },
    { property: 'flexDirection', value: '--ds-space-2' },
    { property: 'padding', value: 'calc(1px + 2px)' },
    { property: 'padding', value: 'fit-content' },
    { property: 'maxWidth', value: 'auto' },
    { property: 'minWidth', value: 'auto' },
    { property: 'borderWidth', value: '50%' },
    { property: 'padding', value: '-4px' },
    { property: 'color', value: 'red;background:url(x)' },
    { property: 'opacity', value: '1.5' },
    { property: 'justifyContent', value: 'left' },
    { property: 'fontFamily', value: 'Comic Sans MS' },
  ] satisfies Change[]) {
    assert.equal(refusal(change).code, 'invalid_edit', `${change.property}: ${change.value}`);
  }
  // A property that takes only the kit's tokens points to them, not to another value.
  assert.match(
    refusal({ property: 'fontFamily', value: 'Comic Sans MS' }).message,
    /Pick one of this kit’s font family tokens/,
  );
});
