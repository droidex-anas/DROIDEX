import { useState } from 'react';

/** Runs what a row was asked to do, and keeps why it failed for that row to show. */
export function useRowProblems() {
  const [problems, setProblems] = useState<Partial<Record<string, string>>>({});
  const run = (name: string, start: () => Promise<unknown>) => {
    setProblems((shown) => ({ ...shown, [name]: undefined }));
    start().catch((error: unknown) => {
      const problem = error instanceof Error ? error.message : String(error);
      setProblems((shown) => ({ ...shown, [name]: problem }));
    });
  };
  return { problems, run };
}
