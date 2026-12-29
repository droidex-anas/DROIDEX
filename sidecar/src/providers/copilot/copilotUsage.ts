import { spawn } from 'node:child_process';
import { childEnv } from '../../childEnv.js';
import { dateMs, numberValue, objectValue, stringValue } from '../../values.js';
import { harnessInvocation } from '../acp/harnessJson.js';
import type { ReportedMeter, UsageReading } from '../session.js';
import { windowUsage } from '../usageLimit.js';

// Copilot counts its limits by the month. Code completions have one too, which
// nothing in DROIDEX draws on.
const QUOTAS = [{ id: 'premium_interactions' }, { id: 'chat', model: 'Chat' }] satisfies Pick<
  ReportedMeter,
  'id' | 'model'
>[];

/**
 * ACP says nothing of the plan. The server Copilot's own SDK talks to does, from
 * the login the CLI already has.
 */
export async function readCopilotUsage(signal: AbortSignal): Promise<UsageReading> {
  const snapshots = objectValue(objectValue(await copilotQuota(signal))?.quotaSnapshots);
  if (!snapshots) throw new Error('GitHub Copilot did not report its usage.');
  const meters = QUOTAS.flatMap((quota): ReportedMeter[] => {
    const snapshot = objectValue(snapshots[quota.id]);
    const remaining = numberValue(snapshot?.remainingPercentage);
    if (!snapshot || snapshot.isUnlimitedEntitlement === true || remaining === undefined) return [];
    return [
      {
        ...quota,
        window: 'monthly',
        ...windowUsage(100 - remaining, dateMs(stringValue(snapshot.resetDate)) || undefined),
      },
    ];
  });
  return meters.length > 0 ? { meters } : { meters, unavailable: 'no_plan_limits' };
}

function copilotQuota(signal: AbortSignal): Promise<unknown> {
  const invocation = harnessInvocation('copilot', ['--headless', '--no-auto-update', '--stdio']);
  if (!invocation) return Promise.reject(new Error('GitHub Copilot is not installed.'));
  // What it prints can name the account, so a failure repeats none of it.
  const failure = new Error('Could not read the usage of GitHub Copilot.');
  const child = spawn(invocation.command, invocation.args, {
    env: childEnv(),
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    stdio: ['pipe', 'pipe', 'ignore'],
    signal,
  });
  return new Promise<unknown>((resolve, reject) => {
    const send = (id: number, method: string) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id, method, params: {} });
      child.stdin.write(`Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`);
    };
    const fail = () => {
      reject(failure);
    };
    child.on('error', fail).on('exit', fail);
    child.stdin.on('error', fail);
    let buffered: Buffer = Buffer.alloc(0);
    child.stdout.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      try {
        for (let next; (next = takeMessage(buffered)); ) {
          buffered = next.rest;
          const { id, result } = next.message;
          if (id === 1) send(2, 'account.getQuota');
          if (id === 2) resolve(result);
        }
      } catch {
        fail();
      }
    });
    send(1, 'connect');
  }).finally(() => {
    child.stdin.destroy();
    child.kill();
    setTimeout(() => child.kill('SIGKILL'), 1000).unref();
  });
}

/** Its messages are framed the way a language server's are. */
function takeMessage(buffered: Buffer) {
  const headerEnd = buffered.indexOf('\r\n\r\n');
  if (headerEnd === -1) return undefined;
  const length = Number(
    /Content-Length: (\d+)/i.exec(buffered.toString('utf8', 0, headerEnd))?.[1],
  );
  if (!Number.isSafeInteger(length)) throw new Error('A message has no length.');
  const start = headerEnd + 4;
  if (buffered.length < start + length) return undefined;
  const message = objectValue(JSON.parse(buffered.toString('utf8', start, start + length)));
  return { message: message ?? {}, rest: buffered.subarray(start + length) };
}
