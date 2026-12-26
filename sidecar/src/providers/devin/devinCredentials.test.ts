import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readDevinLogin } from './devinCredentials.js';

test(
  'Devin credentials respect XDG_DATA_HOME and keep the login server',
  { skip: process.platform === 'win32' },
  async (t) => {
    const xdg = await mkdtemp(join(tmpdir(), 'devin-xdg-'));
    const previous = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = xdg;
    t.after(async () => {
      if (previous === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = previous;
      await rm(xdg, { recursive: true, force: true });
    });
    await mkdir(join(xdg, 'devin'), { recursive: true });
    await writeFile(
      join(xdg, 'devin', 'credentials.toml'),
      'windsurf_api_key = "test-key"\napi_server_url = "https://devin.test"\n',
    );
    assert.deepEqual(await readDevinLogin(), {
      apiKey: 'test-key',
      apiServerUrl: 'https://devin.test',
    });
  },
);
