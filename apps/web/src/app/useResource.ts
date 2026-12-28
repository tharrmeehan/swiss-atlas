import { useCallback, useEffect, useState } from "react";

export type Resource<T> = { data: T | null; error: string | null; retry: () => void };

/** Loads once, aborts on unmount, and can be retried. `load` must be a stable function. */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    load(abort.signal).then(setData, (reason: unknown) => {
      if (abort.signal.aborted) return;
      console.error(reason);
      setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      abort.abort();
    };
  }, [load, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((count) => count + 1);
  }, []);
  return { data, error, retry };
}
