export function lookupRecord<T>(
  entries: Readonly<Partial<Record<string, T>>>,
  key: string,
): T | undefined {
  return entries[key];
}

export function lookupChild<T>(
  entries: Readonly<Partial<Record<string, Readonly<Partial<Record<string, T>>>>>>,
  parentId: string,
  childId: string,
): T | undefined {
  return entries[parentId]?.[childId];
}
