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
    _meta?: { clientType?: string; clientIdentifier?: string };
    clientCapabilities?: { _meta?: { parameterizedModelPicker?: boolean } };
  };
}

const temporaryDirectories: string[] = [];
export function grokInstallMarkerName(): string {
  return process.platform === 'win32' ? 'agent-host.EXE' : 'agent-host';
}

const HARNESS_PATH_ENVS = [
  'OPENCODE_PATH',
  'GROK_PATH',
  'GEMINI_PATH',
  'CURSOR_AGENT_PATH',
  'PI_ACP_PATH',
  'AMP_ACP_PATH',
  'ANTIGRAVITY_PATH',
  'COPILOT_PATH',
];

after(async () => {
  await Promise.all(temporaryDirectories.map((path) => rm(path, { recursive: true, force: true })));
});

export async function acpFixture(
  t: TestContext,
  executableEnv = 'OPENCODE_PATH',
  source = fakeAcpCli,
): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'acp-provider-'));
  temporaryDirectories.push(cwd);
  const executable = join(cwd, 'opencode.cjs');
  await writeFile(executable, source, { mode: 0o755 });
  if (executableEnv === 'GROK_PATH')
    await writeFile(join(cwd, grokInstallMarkerName()), '', { mode: 0o755 });
  const pathEnvs = [...new Set([...HARNESS_PATH_ENVS, executableEnv])];
  const previousPaths = new Map(pathEnvs.map((key) => [key, process.env[key]]));
  const previousLog = process.env.ACP_TEST_REQUEST_LOG;
  for (const key of pathEnvs) {
    if (key === executableEnv) process.env[key] = executable;
    else Reflect.deleteProperty(process.env, key);
  }
  process.env.ACP_TEST_REQUEST_LOG = join(cwd, 'requests.jsonl');
  t.after(() => {
    for (const [key, value] of previousPaths) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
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
