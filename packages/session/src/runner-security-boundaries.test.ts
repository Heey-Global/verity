import { describe, expect, it } from 'vitest';

import { missingSecurityBoundaryMessage } from './runner-security-boundaries.js';

const CURRENT = { managedAgentConfig: true, persistentSessionHomes: true, planningIsolation: true };

describe('missingSecurityBoundaryMessage', () => {
  it('accepts a Sandbox reporting every required boundary', () => {
    expect(
      missingSecurityBoundaryMessage(CURRENT, { persistentSessionHomes: true, planning: true }),
    ).toBeUndefined();
  });

  it('asks for a recreate when the toolkit predates a boundary', () => {
    const older: Record<string, unknown> = { ...CURRENT };
    delete older['planningIsolation'];
    expect(
      missingSecurityBoundaryMessage(older, { persistentSessionHomes: true, planning: true }),
    ).toMatch(/recreate the Sandbox with the updated toolkit/);
  });

  // The v4.115.0 outage: a current toolkit whose isolation probe failed under the
  // runtime was told to recreate the Sandbox, and the recreated one failed the same way.
  it('names the runtime, not the toolkit, when a current toolkit reports a boundary off', () => {
    const message = missingSecurityBoundaryMessage(
      { ...CURRENT, planningIsolation: false },
      { persistentSessionHomes: true, planning: true },
    );
    expect(message).toMatch(/planningIsolation/);
    expect(message).toMatch(/container runtime refuses/);
    expect(message).not.toMatch(/recreate/);
  });

  it('ignores a boundary the turn does not need', () => {
    expect(
      missingSecurityBoundaryMessage(
        { ...CURRENT, planningIsolation: false },
        { persistentSessionHomes: true, planning: false },
      ),
    ).toBeUndefined();
  });
});
