import { useEffect, useState } from 'react';

import { useIsAdministrator } from './useIsAdministrator';

/**
 * How long diagnostics wait for the person's role. An unreachable server is
 * the main reason to be there, and its profile request may never answer.
 */
export const ROLE_WAIT_MS = 3_000;

/**
 * Like {@link useIsAdministrator}, but gives up after `ms` and answers `false`.
 * For screens that must work when the server is unreachable — the main reason
 * to open diagnostics — where the profile request may never answer. Whatever
 * an administrator would add from the server could not be read then anyway.
 */
export function useIsAdministratorWithin(ms: number): boolean | undefined {
  const role = useIsAdministrator();
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return role ?? (timedOut ? false : undefined);
}
