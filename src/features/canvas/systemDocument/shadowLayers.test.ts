import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatShadow, parseShadow } from './shadowLayers';

test('a shadow parses into layers and writes back as it was', () => {
  for (const value of [
    '0 1px 2px rgb(34 30 25 / 0.06)',
    'inset 0 0 0 1px #0000001a',
    '0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 32px hsl(30 10% 10% / 10%)',
  ])
    assert.equal(formatShadow(parseShadow(value) ?? []), value);

  const [layer] = parseShadow('0 16px 44px rgb(0 0 0 / 0.50)') ?? [];
  assert.deepEqual(
    { x: layer.x, blur: layer.blur, spread: layer.spread, alpha: layer.alpha },
    {
      x: { amount: 0, unit: '' },
      blur: { amount: 44, unit: 'px' },
      spread: { amount: 0, unit: '' },
      alpha: 0.5,
    },
  );
});

test('only a shadow whose every colour has a rewritable alpha parses', () => {
  for (const value of ['none', '0 1px 2px black', '0 1px var(--ds-shade)', '4px', '0 1px 2px'])
    assert.equal(parseShadow(value), null, value);
  assert.equal(parseShadow('0 1px 2px rgb(0 0 0 / 0.4), 0 2px 4px black'), null);
});
