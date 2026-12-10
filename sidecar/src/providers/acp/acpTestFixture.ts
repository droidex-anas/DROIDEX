import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import { fakeAcpCli } from './fakeAcpCli.js';

export interface AcpRequestLogEntry {
  method?: string;
  params?: {
    configId?: string;
    value?: unknown;
    mcpServers?: unknown;
    prompt?: unknown;
    sessionId?: string;
    cwd?: string;
    clientCapabilities?: { _meta?: { parameterizedModelPicker?: boolean } };
  };
}

const temporaryDirectories: string[] = [];
after(async () => {
  await Promise.all(temporaryDirectories.map((path) => rm(path, { recursive: true, force: true })));
});

export async function acpFixture(t: TestContext, executableEnv = 'OPENCODE_PATH'): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'acp-provider-'));
  temporaryDirectories.push(cwd);
  const executable = join(cwd, 'opencode.cjs');
  await writeFile(executable, fakeAcpCli, { mode: 0o755 });
  const previousPath = process.env[executableEnv];
  const previousLog = process.env.ACP_TEST_REQUEST_LOG;
  process.env[executableEnv] = executable;
  process.env.ACP_TEST_REQUEST_LOG = join(cwd, 'requests.jsonl');
  t.after(() => {
    if (previousPath === undefined) Reflect.deleteProperty(process.env, executableEnv);
    else process.env[executableEnv] = previousPath;
    if (previousLog === undefined) delete process.env.ACP_TEST_REQUEST_LOG;
    else process.env.ACP_TEST_REQUEST_LOG = previousLog;
  });
  return cwd;
}

export async function acpRequests(cwd: string): Promise<AcpRequestLogEntry[]> {
  try {
    return (await readFile(join(cwd, 'requests.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AcpRequestLogEntry);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
