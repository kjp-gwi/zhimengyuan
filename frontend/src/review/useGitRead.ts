import { useLayoutEffect, useState } from "react";
import { readGit } from "./session";

interface ReadResult<T> {
  data?: T;
  loading: boolean;
  error?: string;
}

// Cancellation alone cannot protect an already resolved response. A read owns
// its result, error and completion only until the view or refresh epoch changes.
export function useGitRead<T>(url: string, epoch: number) {
  const [result, setResult] = useState<ReadResult<T>>({ loading: false });
  useLayoutEffect(() => {
    const owner = new AbortController();
    setResult({ loading: !!url });
    if (url) void readGit<T>(url, owner.signal).then(
      data => { if (!owner.signal.aborted) setResult({ data, loading: false }); },
      error => { if (!owner.signal.aborted) setResult({ error: error.message, loading: false }); },
    );
    return () => owner.abort();
  }, [url, epoch]);
  return result;
}
