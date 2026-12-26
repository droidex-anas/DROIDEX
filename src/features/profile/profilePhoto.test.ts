import assert from 'node:assert/strict';
import test from 'node:test';

import { profileToSave } from './profilePhoto';

const photo = 'data:image/webp;base64,UklGRg==';

test('saving the profile keeps its photo when only the nickname changed', () => {
  assert.deepEqual(profileToSave({ displayName: '  Ada L ', username: 'ada', photo }), {
    displayName: 'Ada L',
    username: 'ada',
    photo,
  });
});

test('a removed photo is left out of the saved profile, which clears it', () => {
  const saved = profileToSave({ displayName: 'Ada', username: ' Ada ' });
  assert.deepEqual(saved, { displayName: 'Ada', username: 'ada' });
  assert.equal('photo' in saved, false);
});
