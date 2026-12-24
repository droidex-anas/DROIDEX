/** Keeps `value` in a map that remembers only the last `limit` keys set. */
export function setRecent<V>(values: Map<string, V>, key: string, value: V, limit = 100): void {
  values.delete(key);
  values.set(key, value);
  for (const oldest of values.keys()) {
    if (values.size <= limit) break;
    values.delete(oldest);
  }
}
