import { dateMs, numberValue, objectValue, stringValue } from '../../values.js';
import { harnessJson } from '../acp/harnessJson.js';
import type { UsageReading } from '../session.js';
import { usageWindow, windowUsage } from '../usageLimit.js';

/** `grok usage` prints how much of the plan is used. */
export async function readGrokUsage(signal: AbortSignal): Promise<UsageReading> {
  const answer = await harnessJson('grok', ['usage', '--json'], 'usage', { signal });
  const plan = objectValue(answer?.json);
  if (plan?.status !== 'ok') throw new Error('Grok Build did not report its usage.');
  const usedPercent = numberValue(plan.usedPercent);
  if (usedPercent === undefined) return { meters: [], unavailable: 'no_plan_limits' };
  const window = usageWindow(plan.period);
  return {
    meters: [
      {
        id: 'plan',
        ...(window ? { window } : {}),
        ...windowUsage(usedPercent, dateMs(stringValue(plan.resetsAt)) || undefined),
      },
    ],
  };
}
