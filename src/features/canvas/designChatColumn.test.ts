import assert from 'node:assert/strict';
import test from 'node:test';
import { chatColumnMax } from './designChatColumn';

test('the board keeps 480px of the row, and Edit’s floating panel asks for none', () => {
  assert.equal(chatColumnMax(1300), 720);
  assert.equal(chatColumnMax(1000), 520);
  // A narrow row still leaves the chat its minimum, and the board takes what is left.
  assert.equal(chatColumnMax(700), 320);
  // Unmeasured, the row does not clamp the chat yet.
  assert.equal(chatColumnMax(0), 720);
});
