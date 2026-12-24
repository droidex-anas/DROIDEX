/** What was measured or drawn before, for the last `limit` keys seen. */
export function createRecentValues<V>(limit: number): {
  get: (key: string) => V | undefined;
  set: (key: string, value: V) => void;
} {
  const values = new Map<string, V>();
  return {
    get: (key) => values.get(key),
    set(key, value) {
      values.delete(key);
      values.set(key, value);
      for (const oldest of values.keys()) {
        if (values.size <= limit) break;
        values.delete(oldest);
      }
    },
  };
}
