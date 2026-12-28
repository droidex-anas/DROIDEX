import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from '../../childEnv.js';
import { streamingInvocation } from '../../CliInstaller.js';
import type { HarnessQuestions } from '../acp/acpQuestion.js';

const run = promisify(execFile);
const AGENT = 'droidex-question';

/**
 * An agent of its own takes nothing from the user or a checkout, and its instructions are all
 * the model gets. Antigravity still adds `manage_task`, which only reaches commands that the
 * session itself started, and this one can start none.
 */
export const antigravityQuestions: HarnessQuestions = {
  minimumVersion: '1.6.4',
  async start(folder, instructions) {
    const agents = join(folder, '.agents', 'agents');
    await mkdir(agents, { recursive: true });
    await writeFile(
      join(agents, `${AGENT}.md`),
      `---\nname: ${AGENT}\ndescription: Answers one question.\nmainAgent: true\ninheritScopes: none\ntools: []\n---\n${instructions}\n`,
    );
    return {
      launchArgs: ['acp', '--process-per-session', '--add-dir', folder, '--agent', AGENT],
    };
  },
  async forget(executable, sessionId) {
    const { command, args, windowsVerbatimArguments } = streamingInvocation({
      command: executable,
      args: ['conversations', 'clean', '--yes', sessionId],
    });
    try {
      await run(command, args, { env: childEnv(), timeout: 10_000, windowsVerbatimArguments });
    } finally {
      // Its own command leaves the transcript.
      await rm(join(homedir(), '.gemini', 'antigravity-cli', 'brain', sessionId), {
        recursive: true,
        force: true,
      });
    }
  },
};
