// Runs Claude Code against DROIDEX's own tools and counts the calls they refuse.
// See README.md. Edit cases.ts to add or change a case.

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { cases, type Stage } from './cases.js';

const model = process.env.EVAL_MODEL ?? 'haiku';
const runs = Number(process.env.EVAL_RUNS ?? 4);
const only = process.env.EVAL_CASE;

interface Score {
  done: boolean;
  calls: number;
  refused: string[];
}

/** One Claude Code session that has the case's tools and nothing else. */
async function play({ server, prompt, done }: Stage): Promise<Score> {
  const { url, headers = [] } = (await server.start()) as {
    url: string;
    headers?: { name: string; value: string }[];
  };
  const mcp = {
    type: 'http',
    url,
    headers: Object.fromEntries(headers.map(({ name, value }) => [name, value])),
  };
  const cwd = await mkdtemp(join(tmpdir(), 'droidex-eval-'));
  const env = { ...process.env, HOME: userInfo().homedir, ENABLE_TOOL_SEARCH: 'false' };
  for (const name of Object.keys(env)) if (/^CLAUDE(CODE|_CODE)/.test(name)) delete env[name];
  const child = spawn(
    'claude',
    [
      ...['-p', prompt, '--model', model, '--tools', '', '--setting-sources', ''],
      ...['--strict-mcp-config', '--allowedTools', `mcp__${server.name}`],
      ...['--mcp-config', JSON.stringify({ mcpServers: { [server.name]: mcp } })],
      ...['--output-format', 'stream-json', '--verbose', '--no-session-persistence'],
    ],
    { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 240_000 },
  );
  const score: Score = { done: false, calls: 0, refused: [] };
  const names = new Map<string, string>();
  for await (const line of createInterface({ input: child.stdout })) {
    const { message } = JSON.parse(line) as { message?: { content?: unknown } };
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content) {
      if (block.type === 'tool_use') {
        score.calls += 1;
        names.set(block.id, block.name.replace(/^mcp__.*__/, ''));
        if (process.env.EVAL_SHOW) console.log(block.name, JSON.stringify(block.input));
      }
      if (block.type === 'tool_result' && block.is_error)
        score.refused.push(`${names.get(block.tool_use_id)}: ${JSON.stringify(block.content)}`);
    }
  }
  score.done = await done();
  await server.close();
  await rm(cwd, { recursive: true, force: true });
  return score;
}

for (const [name, stage] of Object.entries(cases)) {
  if (only && !name.includes(only)) continue;
  void test(name, { concurrency: 4 }, async (t) => {
    const scores: Score[] = [];
    await Promise.all(
      Array.from({ length: runs }, (_, i) =>
        t.test(`run ${String(i + 1)}`, async (run) => {
          scores.push(await play(await stage(run)));
        }),
      ),
    );
    const mean = (of: (score: Score) => number) =>
      (scores.reduce((sum, score) => sum + of(score), 0) / scores.length).toFixed(1);
    t.diagnostic(
      `${name} (${model}): done ${String(scores.filter((s) => s.done).length)}/${String(runs)}, ` +
        `${mean((s) => s.calls)} calls, ${mean((s) => s.refused.length)} refused`,
    );
    for (const text of new Set(scores.flatMap((s) => s.refused))) t.diagnostic(text.slice(0, 400));
  });
}
