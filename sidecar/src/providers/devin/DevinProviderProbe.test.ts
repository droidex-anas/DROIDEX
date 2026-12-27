import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { fixture } from '../../testing/devinProviderFixture.js';
import { writeDevinTestCredentials } from '../../testing/devinAcpCli.js';

test('Devin probe refuses a signed-out login and deletes its provisional session', async (t) => {
  const h = await fixture(t);
  await rm(h.credentials);
  const signedOut = await h.provider.probe(new AbortController().signal);
  assert.equal(signedOut.readiness, 'unauthenticated');
  assert.match(signedOut.message ?? '', /devin auth login/);
  await assert.rejects(h.provider.create(h.input), /signed out/);
  await writeFile(h.credentials, 'windsurf_api_key = "wrong-key"\n');
  const rejected = await h.provider.probe(new AbortController().signal);
  assert.equal(rejected.readiness, 'unauthenticated');
  assert.match(rejected.message ?? '', /sign in again/);
  await writeDevinTestCredentials();
  const ready = await h.provider.probe(new AbortController().signal);
  assert.equal(ready.readiness, 'ready');
  assert.ok((await h.requests()).some((request) => request.method === 'session/delete'));
});
