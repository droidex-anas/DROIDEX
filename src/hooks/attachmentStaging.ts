export function createPendingAdditions() {
  let generation = 0;
  const pending = new Set<Promise<unknown>>();
  return {
    stamp: () => generation,
    isStale: (stamped: number) => stamped !== generation,
    invalidate: () => {
      generation += 1;
    },
    track: (task: Promise<unknown>) => {
      pending.add(task);
      const done = () => {
        pending.delete(task);
      };
      void task.then(done, done);
    },
    // Snapshot only: a late paste during submit stays for the next prompt.
    knownSettled: async (): Promise<void> => {
      await Promise.allSettled([...pending]);
    },
  };
}

type PendingAdditions = ReturnType<typeof createPendingAdditions>;

// Submit waits only for crops of attachments before its cutoff.
export function createCropMutations() {
  const pending = new Set<{ sequence: number; promise: Promise<unknown> }>();
  return {
    track(sequence: number, task: Promise<unknown>) {
      const entry = { sequence, promise: task };
      pending.add(entry);
      const done = () => {
        pending.delete(entry);
      };
      void task.then(done, done);
    },
    waitBeforeCutoff: async (cutoff: number): Promise<void> => {
      let inflight = [...pending].filter((crop) => crop.sequence < cutoff);
      while (inflight.length > 0) {
        await Promise.allSettled(inflight.map((crop) => crop.promise));
        inflight = [...pending].filter((crop) => crop.sequence < cutoff);
      }
    },
  };
}

export async function saveImageUnlessStale(
  additions: PendingAdditions,
  stamp: number,
  save: () => Promise<string>,
  discard: (path: string) => Promise<void>,
): Promise<string | null> {
  // A file cleared while writing can only be deleted after its save resolves.
  const path = await save();
  if (!additions.isStale(stamp)) return path;
  void discard(path);
  return null;
}

export function pathsInSequence(items: readonly { path: string; sequence: number }[]): string[] {
  return [...items].sort((a, b) => a.sequence - b.sequence).map((item) => item.path);
}
