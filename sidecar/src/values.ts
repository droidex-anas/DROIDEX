// Generic, sidecar-wide value coercion guards. Several parsing paths
// (SessionManager, history, the browser runtime) need the same strict
// string/number extraction from untyped JSON; centralizing it keeps the
// behavior from silently diverging across copies. Catalog parsers
// (modelCatalog, DroidCliCatalog) intentionally use looser coercion and
// keep their own variants.
import { isRecord, type Autonomy } from '@droidex/protocol';

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function firstNonEmpty(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

// Untyped JSON carries "absent" as both a missing key and a blank string; this
// collapses the two so callers can treat any result as real content.
export function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function normalizeAutonomy(value: unknown): Autonomy | undefined {
  if (
    value === 'off' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'bypass'
  )
    return value;
  return undefined;
}

export function uniqueStrings(values: (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

export function objectValue(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

export function dateMs(value?: string): number {
  if (!value) return 0;
  const ms = +new Date(value);
  return Number.isFinite(ms) ? ms : 0;
}

export function boundedInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
