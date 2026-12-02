import type { ProjectQAMetrics, VerityClient } from '@verity/mobile';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A project's weekly QA numbers. `undefined` until the first answer; a failed
 * refresh keeps the last numbers. `revision` reloads them.
 */
export function useQAMetrics(
  client: VerityClient | null,
  projectId: string,
  revision?: unknown,
): {
  data: ProjectQAMetrics | undefined;
  error: string | undefined;
  reload: () => Promise<void>;
} {
  const [data, setData] = useState<ProjectQAMetrics>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!client) return;
    const request = ++latest.current;
    try {
      const next = await client.projectQA.metrics(projectId);
      if (request !== latest.current) return;
      setData(next);
      setError(undefined);
    } catch (caught) {
      if (request !== latest.current) return;
      // An answer this app cannot read says so in words, not as a list of schema issues.
      setError(
        caught instanceof Error && caught.name !== 'ZodError'
          ? caught.message
          : 'Could not read the weekly numbers. Update the app or try again later.',
      );
    }
  }, [client, projectId]);
  useEffect(() => {
    setData(undefined);
    setError(undefined);
  }, [projectId]);
  useEffect(() => {
    void reload();
  }, [reload, revision]);
  return { data, error, reload };
}
