// A promise settles a step late, so React would show the fallback, and hold it,
// for code that is already here. One that answers at once skips the fallback.
function settled<T>(value: T): Promise<T> {
  const promise = Promise.resolve(value);
  promise.then = ((onValue?: (value: T) => unknown) =>
    onValue ? Promise.resolve(onValue(value)) : promise) as typeof promise.then;
  return promise;
}

/** A loader for `lazy` of one export of a module. */
export const named = <M, K extends keyof M>(load: () => Promise<M>, key: K) => {
  let loaded: { default: M[K] } | undefined;
  return () =>
    loaded
      ? settled(loaded)
      : load().then((module) => {
          loaded = { default: module[key] };
          return loaded;
        });
};
