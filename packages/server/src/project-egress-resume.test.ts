import { describe, expect, it, vi } from 'vitest';
import type { EgressRequest } from '@verity/store';
import { createProjectEgressResume } from './project-egress-resume.js';

const request: EgressRequest = {
  id: 'r1',
  target: { host: 'example.com', protocol: 'tcp', port: 443 },
  revision: 2,
  requestedBy: ['sandbox'],
  createdAt: 1,
  expiresAt: null,
  status: 'allowed',
};
const input = { projectId: 'p1', sessionId: 's1', userId: 'u1', request };

describe('createProjectEgressResume', () => {
  const setup = (patch: { projectId?: string; permitted?: boolean; accepted?: boolean } = {}) => {
    const dispatchTurnWhenIdle = vi.fn(async () => ({ accepted: patch.accepted ?? true }));
    const hasProjectPermission = vi.fn(async () => patch.permitted ?? true);
    const resume = createProjectEgressResume({
      store: {
        getSession: vi.fn(async () => ({ projectId: patch.projectId ?? 'p1' })),
        hasProjectPermission,
      } as never,
      conductor: { dispatchTurnWhenIdle },
    });
    return { resume, dispatchTurnWhenIdle, hasProjectPermission };
  };

  it('continues the session once, as the approver, with the approved destination', async () => {
    const { resume, dispatchTurnWhenIdle, hasProjectPermission } = setup();
    await expect(resume(input)).resolves.toBe(true);
    expect(hasProjectPermission).toHaveBeenCalledWith('u1', 'p1', 'execute');
    expect(dispatchTurnWhenIdle).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('example.com, port 443 (TCP)'),
      {},
      expect.objectContaining({
        // A replayed decision response must not start a second turn.
        durableDispatchId: 'network-approval:r1',
        initiatedBy: { userId: 'u1' },
      }),
    );
  });

  it('never starts a turn in another project, without execute rights or for a denial', async () => {
    for (const fixture of [setup({ projectId: 'p2' }), setup({ permitted: false })]) {
      await expect(fixture.resume(input)).resolves.toBe(false);
      expect(fixture.dispatchTurnWhenIdle).not.toHaveBeenCalled();
    }
    const denied = setup();
    await expect(
      denied.resume({ ...input, request: { ...request, status: 'denied' } }),
    ).resolves.toBe(false);
    expect(denied.dispatchTurnWhenIdle).not.toHaveBeenCalled();
  });

  it('reports a busy session as not continued', async () => {
    await expect(setup({ accepted: false }).resume(input)).resolves.toBe(false);
  });
});
