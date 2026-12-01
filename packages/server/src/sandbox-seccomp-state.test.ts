import { describe, expect, it, vi } from 'vitest';

import {
  SANDBOX_SECCOMP_PROFILE_ID,
  SANDBOX_SECCOMP_PROFILE_LABEL,
} from './project-sandbox-seccomp.js';
import { sandboxSeccompState } from './sandbox-seccomp-state.js';

const gvisor = (label?: string) => ({
  runtime: 'runsc-project',
  labels: label === undefined ? {} : { [SANDBOX_SECCOMP_PROFILE_LABEL]: label },
});

describe('sandboxSeccompState', () => {
  it('does not ask the Runner of a Sandbox that carries the current profile', async () => {
    const probe = vi.fn(async () => false);
    const opts = { dataVolumeRoot: '/srv/verity', supervisorScriptIsolation: probe };
    expect(await sandboxSeccompState(opts, gvisor(SANDBOX_SECCOMP_PROFILE_ID), 'runners/p')).toBe(
      'current',
    );
    expect(await sandboxSeccompState(opts, { runtime: 'runc', labels: {} }, 'runners/p')).toBe(
      'current',
    );
    expect(await sandboxSeccompState(opts, null, 'runners/p')).toBe('current');
    expect(probe).not.toHaveBeenCalled();
  });

  it('asks the Runner of a stale Sandbox at its own socket', async () => {
    const probe = vi.fn(async () => false);
    const opts = { dataVolumeRoot: '/srv/verity', supervisorScriptIsolation: probe };
    expect(await sandboxSeccompState(opts, gvisor('older'), 'runners/u1/p')).toBe('broken');
    expect(probe).toHaveBeenCalledWith('/srv/verity/runners/u1/p');
  });

  // Only a Runner that says isolation failed proves the Sandbox broken. An unknown
  // answer replacing it at once would rebuild working Sandboxes outside the budget.
  it.each([true, undefined])('reads a Runner answering %s as stale', async (answer) => {
    const opts = { dataVolumeRoot: '/srv/verity', supervisorScriptIsolation: async () => answer };
    expect(await sandboxSeccompState(opts, gvisor(undefined), 'runners/p')).toBe('stale');
  });

  it('reads a stale Sandbox without a data volume as stale', async () => {
    expect(await sandboxSeccompState({}, gvisor('older'), 'runners/p')).toBe('stale');
  });
});
