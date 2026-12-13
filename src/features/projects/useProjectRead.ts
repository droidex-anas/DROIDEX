import { useEffect, useState } from 'react';

export interface ProjectRead<T> {
  /** Undefined until the first read lands; a later read keeps showing the last value. */
  value: T | undefined;
  error: string | null;
  loading: boolean;
  retry: () => void;
}

/** Reads part of a Project again whenever `version` moves, such as the Project's `updatedAt`. */
export function useProjectRead<T>(
  projectId: string,
  version: number,
  read: (projectId: string) => Promise<T>,
): ProjectRead<T> {
  const [state, setState] = useState<Omit<ProjectRead<T>, 'retry'>>({
    value: undefined,
    error: null,
    loading: true,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setState((previous) => ({ ...previous, loading: true }));
    read(projectId).then(
      (value) => {
        if (current) setState({ value, error: null, loading: false });
      },
      (error: unknown) => {
        if (current)
          setState((previous) => ({
            value: previous.value,
            error: error instanceof Error ? error.message : String(error),
            loading: false,
          }));
      },
    );
    return () => {
      current = false;
    };
  }, [projectId, version, read, attempt]);

  return {
    ...state,
    retry: () => {
      setAttempt((count) => count + 1);
    },
  };
}
