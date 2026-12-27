import assert from 'node:assert/strict';
import test from 'node:test';
import {
  componentPins,
  pinsUnderKit,
  tagComponent,
  unpinComponents,
  unpinSentComponents,
  type ComponentPin,
} from './componentPins';

const ACME = { id: 'acme', version: 3, mode: 'light' as const };

function pin(
  name: string,
  kit = ACME,
  kitName = 'Acme',
  props: ComponentPin['props'] = [],
): ComponentPin {
  return { kit, kitName, name, props };
}

test('a sent prompt takes off only the tags it was composed with, not a tag made again since', () => {
  tagComponent('chat-s', pin('Button'));
  tagComponent('chat-s', pin('Card'));
  const sent = componentPins('chat-s');
  tagComponent('chat-s', pin('Button', { ...ACME, version: 4 }));
  unpinSentComponents('chat-s', sent);
  assert.deepEqual(componentPins('chat-s'), [pin('Button', { ...ACME, version: 4 })]);
  unpinComponents('chat-s');
});

test('tags of the request’s kit follow it to its current version, mode and name', () => {
  const slate = pin('Card', { id: 'slate', version: 1, mode: 'dark' }, 'Slate');
  const pins = [pin('Button'), slate];
  const current = { ...ACME, version: 4, mode: 'dark' as const };
  assert.deepEqual(pinsUnderKit(pins, current, null, null), [pin('Button', current), slate]);
  const renamed = { ref: current, name: 'Acme 2' };
  assert.deepEqual(pinsUnderKit(pins, current, renamed, null), [
    pin('Button', current, 'Acme 2'),
    slate,
  ]);
  assert.equal(pinsUnderKit(pins, ACME, { ref: ACME, name: 'Acme' }, null), pins);
  assert.equal(pinsUnderKit(pins, null, null, null), pins);
});
