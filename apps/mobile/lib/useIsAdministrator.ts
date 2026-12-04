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
// The last answer per server, so Home keeps its header while it asks again.
let known: { server: string; administrator: boolean } | undefined;

export function useIsAdministrator(enabled = true): boolean | undefined {
  const demo = useDemoRevision();
  const server = `${useServerRevision()}:${demo}`;
  const remembered = () => (enabled && known?.server === server ? known.administrator : undefined);
  const [administrator, setAdministrator] = useState<boolean | undefined>(remembered);
  useEffect(() => {
    let active = true;
    setAdministrator(remembered());
    if (!enabled) return;
    const client = createVerityClient();
    if (client === null) return;
    // Asked inside the promise, so a client that throws at once falls back too.
    Promise.resolve()
      .then(() => client.people.myProfile())
      .then((profile) => {
        known = { server, administrator: profile.role === 'administrator' };
        if (active) setAdministrator(known.administrator);
      })
      .catch(() => {
        if (active) setAdministrator(true);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `remembered` reads these
  }, [server, enabled]);
  return administrator;
}
