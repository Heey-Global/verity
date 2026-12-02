// Whether the signed-in person administers this Verity instance (ADR 0023 §1).
// The app only hides what an invited member could not use anyway, such as
// creating projects; every route checks again on the server.
import { useEffect, useState } from 'react';

import { createVerityClient } from './client';
import { useDemoRevision } from './demoMode';
import { useServerRevision } from './serverSwitch';

/**
 * `true` for an administrator, `false` for an invited member, `undefined`
 * until the server answered. A server without accounts has no profile (it
 * answers 401) and its one operator administers it; any other failure also
 * reads as `true`, so an unreachable profile never hides the administrator's
 * own controls. The server still refuses what a member may not do.
 * `enabled: false` asks nothing and stays `undefined`.
 */
export function useIsAdministrator(enabled = true): boolean | undefined {
  const [administrator, setAdministrator] = useState<boolean>();
  const demo = useDemoRevision();
  const server = useServerRevision();
  useEffect(() => {
    let active = true;
    setAdministrator(undefined);
    if (!enabled) return;
    const client = createVerityClient();
    if (client === null) return;
    client.people
      .myProfile()
      .then((profile) => {
        if (active) setAdministrator(profile.role === 'administrator');
      })
      .catch((error: unknown) => {
        if (!active) return;
        setAdministrator(true);
      });
    return () => {
      active = false;
    };
  }, [demo, server, enabled]);
  return administrator;
}
