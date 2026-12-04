import assert from 'node:assert/strict';
import test from 'node:test';
import { listListeningPorts, parseLsofListeners, parseNetstatListeners } from './listeningPorts.js';
import { tolerantCommandRunner } from './processTree.js';

test('parseLsofListeners groups ports by pid', () => {
  const out = ['p800', 'n*:5173', 'n[::1]:5173', 'p900', 'n127.0.0.1:3000', 'n127.0.0.1:3001'].join(
    '\n',
  );
  const ports = parseLsofListeners(out);
  assert.deepEqual(ports.get(800), [5173]);
  assert.deepEqual(ports.get(900), [3000, 3001]);
});

test('lsof exit 1 without output clears ports; a failed or diagnosed run keeps the previous ones', async () => {
  assert.equal(
    await listListeningPorts(() => Promise.reject(new Error('spawn lsof ENOENT'))),
    null,
  );
  const empty = await listListeningPorts(() =>
    tolerantCommandRunner(process.execPath, ['-e', 'process.exit(1)']),
  );
  assert.deepEqual(empty, new Map());
  const failed = await listListeningPorts(() =>
    tolerantCommandRunner(process.execPath, [
      '-e',
      'process.stderr.write("permission denied"); process.exit(1)',
    ]),
  );
  assert.equal(failed, null);
});

test('Windows netstat listeners group TCP ports by owning pid', async () => {
  const out = [
    '  TCP    0.0.0.0:5173           0.0.0.0:0              LISTENING       800',
    '  TCP    [::]:3000              [::]:0                 LISTENING       900',
    '  TCP    127.0.0.1:3001         127.0.0.1:4000         ESTABLISHED     900',
  ].join('\r\n');
  assert.deepEqual(parseNetstatListeners(out).get(800), [5173]);
  assert.deepEqual(parseNetstatListeners(out).get(900), [3000]);

  const ports = await listListeningPorts((file, args) => {
    assert.equal(file, 'netstat.exe');
    assert.deepEqual(args, ['-ano', '-p', 'tcp']);
    return Promise.resolve(out);
  }, 'win32');
  assert.deepEqual(ports?.get(800), [5173]);
});
