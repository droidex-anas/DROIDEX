import { dateMs, numberValue, objectValue, stringValue } from '../../values.js';
import { harnessJson } from '../acp/harnessJson.js';
import type { ReportedMeter, UsageReading } from '../session.js';
import { usageWindow, windowUsage } from '../usageLimit.js';

/** `agy usage` prints what is left of each group of models, one bucket per window. */
export async function readAntigravityUsage(signal: AbortSignal): Promise<UsageReading> {
  const answer = await harnessJson('antigravity', ['usage', '--json'], 'usage', { signal });
  const report = objectValue(answer?.json);
  const groups = objectValue(objectValue(report?.command)?.data)?.groups;
  if (report?.status !== 'SUCCESS' || !Array.isArray(groups))
    throw new Error('Antigravity did not report its usage.');
  const meters = groups.flatMap((value: unknown): ReportedMeter[] => {
    const group = objectValue(value);
    if (!Array.isArray(group?.buckets)) return [];
    // The only group is the whole plan, so its name would say nothing.
    const model = groups.length > 1 ? stringValue(group.name) : undefined;
    return group.buckets.flatMap((entry: unknown) => {
      const bucket = objectValue(entry);
      const id = stringValue(bucket?.id);
      const remaining = numberValue(bucket?.remaining_fraction);
      if (!id || remaining === undefined) return [];
      const window = usageWindow(bucket?.window);
      return {
        id,
        ...(window ? { window } : {}),
        ...(model ? { model } : {}),
        ...windowUsage((1 - remaining) * 100, dateMs(stringValue(bucket?.reset_time)) || undefined),
      };
    });
  });
  return meters.length > 0 ? { meters } : { meters, unavailable: 'no_plan_limits' };
}
