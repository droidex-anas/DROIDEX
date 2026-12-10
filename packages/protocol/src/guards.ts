export type Check = (value: unknown) => boolean;
export type Guard<T> = (value: unknown) => value is T;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const isStr: Guard<string> = (value): value is string => typeof value === 'string';

export const isNonEmptyStr: Guard<string> = (value): value is string =>
  typeof value === 'string' && value.length > 0;

export const isBool: Guard<boolean> = (value): value is boolean => typeof value === 'boolean';

export const isNum: Guard<number> = (value): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const isNonNegInt: Guard<number> = (value): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isPosInt: Guard<number> = (value): value is number => isNonNegInt(value) && value > 0;

export function boundedStr(max: number): Guard<string> {
  return (value): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= max;
}

export function boundedInt(min: number, max: number): Guard<number> {
  return (value): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function lit<const T extends string | number | boolean | null>(expected: T): Guard<T> {
  return (value): value is T => value === expected;
}

export function oneOf<const T extends readonly (string | number | boolean | null)[]>(
  values: T,
): Guard<T[number]> {
  const set = new Set<unknown>(values);
  return (value): value is T[number] => set.has(value);
}

export function opt(check: Check): Check {
  return (value) => value === undefined || check(value);
}

export function nullable(check: Check): Check {
  return (value) => value === null || check(value);
}

export function arr(item: Check, max?: number): Check {
  return (value) =>
    Array.isArray(value) && (max === undefined || value.length <= max) && value.every(item);
}

export function rec(valueCheck: Check, maxKeys?: number): Check {
  return (value) => {
    if (!isRecord(value)) return false;
    const values = Object.values(value);
    return (maxKeys === undefined || values.length <= maxKeys) && values.every(valueCheck);
  };
}

export function fields(
  shape: Record<string, Check>,
  extra?: (value: Record<string, unknown>) => boolean,
): (value: Record<string, unknown>) => boolean {
  const entries = Object.entries(shape);
  return (value) => {
    for (const [key, check] of entries) {
      if (!check(value[key])) return false;
    }
    return extra === undefined || extra(value);
  };
}

export function obj(
  shape: Record<string, Check>,
  extra?: (value: Record<string, unknown>) => boolean,
): Check {
  const check = fields(shape, extra);
  return (value) => isRecord(value) && check(value);
}

export function strictObj(
  shape: Record<string, Check>,
  extra?: (value: Record<string, unknown>) => boolean,
): Check {
  const allowed = new Set(Object.keys(shape));
  const check = fields(shape, extra);
  return (value) =>
    isRecord(value) && Object.keys(value).every((key) => allowed.has(key)) && check(value);
}

export function tagged<K extends string, U extends Record<K, string>>(
  key: K,
  variants: Record<U[K], (value: Record<string, unknown>) => boolean>,
): Guard<U> {
  const table = new Map<string, (value: Record<string, unknown>) => boolean>(
    Object.entries(variants),
  );
  return (value): value is U => {
    if (!isRecord(value)) return false;
    const tag = value[key];
    if (typeof tag !== 'string') return false;
    return table.get(tag)?.(value) ?? false;
  };
}

export function or(...checks: Check[]): Check {
  return (value) => checks.some((check) => check(value));
}

export const isTrue: Guard<true> = lit(true);
export const isOptStr: Check = opt(isStr);
export const isOptBool: Check = opt(isBool);
export const isOptNonNegInt: Check = opt(isNonNegInt);
export const isStrArr: Check = arr(isStr);
