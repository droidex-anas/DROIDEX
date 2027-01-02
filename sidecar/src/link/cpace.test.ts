// The test vectors of draft-irtf-cfrg-cpace-21, appendix B.3.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Cpace } from './cpace.js';

const bytes = (hex: string) => Buffer.from(hex, 'hex');
const INPUTS = {
  password: 'Password',
  channelId: '\x0bA_initiator\x0bB_responder',
  sessionId: bytes('7e4b4791d6a8ef019b936c79fb7f2c57'),
  initiator: 'ADa',
  responder: 'ADb',
};
const SHARE_A = bytes('d6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0eec482b9157');
const SHARE_B = bytes('3ea7e0b19560d7c0b0f5734f63b955286dfa8232b5ebe63324e2d9e7433f7258');

test('both sides come to the shares and the key of the draft', () => {
  const a = new Cpace(
    'initiator',
    INPUTS,
    bytes('da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08'),
  );
  const b = new Cpace(
    'responder',
    INPUTS,
    bytes('d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d'),
  );
  assert.deepEqual(Buffer.from(a.share), SHARE_A);
  assert.deepEqual(Buffer.from(b.share), SHARE_B);
  const key = bytes(
    'b69effbf61b51d56401c0f65601abe428de8206feaaf0e32198896dcae7b35cd' +
      '2b38950a39dfd5d4a79164614c2984f7daa460b588c1e80c3fa2068af7900447',
  );
  assert.deepEqual(a.key(SHARE_B), key);
  assert.deepEqual(b.key(SHARE_A), key);
});

test('a share that is no point, or the neutral one, ends the run', () => {
  const side = new Cpace('responder', INPUTS);
  const noPoint = '2b3c6b8c4f3800e7aef6864025b4ed79bd599117e427c41bd47d93d654b4a51c';
  assert.throws(() => side.proofs(bytes(noPoint)));
  assert.throws(() => side.proofs(new Uint8Array(32)));
});
