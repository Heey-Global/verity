import { PROJECT_IMAGE_REBUILDING_WARNING } from '@verity/events';
import { describe, expect, it, vi } from 'vitest';

import type { ManagedDevServerManager } from './managed-dev-server-manager.js';
import { PreviewShareConflictError } from './preview-network-policy.js';
import { runningDevServerNames } from './project-recreate-errors.js';
import { ProvisioningError } from './provisioner.js';
import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

async function project(id: string, overrides: { provisionWarning?: string } = {}) {
  await ctx.store.upsertProject({
    id,
    owner: 'heey-global',
    repo: 'heey-website',
    containerName: `dev-${id}`,
    state: 'active',
  });
  if (overrides.provisionWarning !== undefined)
    await ctx.store.updateProjectState(id, 'active', null, overrides.provisionWarning);
  return (await ctx.store.getProject(id))!;
}

async function recreate(
  deps: Partial<Parameters<typeof buildServer>[0]>,
  id: string,
  body: Record<string, unknown> = { forceRebuild: true },
) {
  const server = buildServer({ eventStore: ctx.store, bus, conductor, ...deps });
  try {
    return await server.inject({
      method: 'POST',
      url: `/verity-control/projects/${id}/recreate-container`,
      payload: body,
    });
  } finally {
    await server.close();
  }
}

// Observed: "Rebuild image" answered "project 21fd310e-… has a running dev
// server", naming the project by an ID nobody reading the Sandbox page knows.
it('names the project, not its ID, when a running dev server refuses a recreate', async () => {
  const record = await project('p-dev-server');
  const recreateContainer = vi.fn();
  const res = await recreate(
    {
      provisioner: { provision: vi.fn(), recreateContainer },
      managedDevServerManager: {
        hasRunningServers: (projectId: string) => projectId === 'p-dev-server',
        hasUnverifiedServers: () => false,
        hasRunningSessionServers: () => false,
      } as unknown as ManagedDevServerManager,
    },
    'p-dev-server',
  );
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: 'project_active' });
  expect(res.json().error).toContain(`“${record.name}” has a running dev server`);
  expect(res.json().error).not.toContain('p-dev-server');
  expect(recreateContainer).not.toHaveBeenCalled();
});

// Observed: a second "Rebuild image" while the first still ran came back as a
// bare "internal error", although the rebuild itself went on fine.
describe('a rebuild already under way', () => {
  // The stored notice outlives a crashed rebuild; it must never block the
  // rebuild that would repair it. Only the running operation refuses.
  it('does not refuse on a rebuild notice alone', async () => {
    const record = await project('p-stale', { provisionWarning: PROJECT_IMAGE_REBUILDING_WARNING });
    const recreateContainer = vi.fn(async () => record);
    const res = await recreate(
      { provisioner: { provision: vi.fn(), recreateContainer } },
      'p-stale',
    );
    expect(res.statusCode).toBe(200);
    expect(recreateContainer).toHaveBeenCalledOnce();
  });

  it('is reported as already rebuilding when the provisioner holds the project', async () => {
    await project('p-in-flight');
    const recreateContainer = vi.fn(async () => {
      throw new ProvisioningError('project p-in-flight is already provisioning');
    });
    const res = await recreate(
      { provisioner: { provision: vi.fn(), recreateContainer } },
      'p-in-flight',
    );
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'already_rebuilding' });
  });
});

describe('failures the provisioner did not classify', () => {
  it('reports a preview conflict as the reader’s to resolve', async () => {
    await project('p-preview');
    const recreateContainer = vi.fn(async () => {
      throw new PreviewShareConflictError('Project has an active public preview');
    });
    const res = await recreate(
      { provisioner: { provision: vi.fn(), recreateContainer } },
      'p-preview',
    );
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'preview_conflict' });
  });

  it('says what failed instead of "internal error"', async () => {
    const record = await project('p-broken');
    const recreateContainer = vi.fn(async () => {
      throw new Error('docker: container name already in use\nstack detail');
    });
    const res = await recreate(
      { provisioner: { provision: vi.fn(), recreateContainer } },
      'p-broken',
    );
    expect(res.statusCode).toBe(500);
    expect(res.json().error).toBe(
      `Recreating the sandbox of “${record.name}” failed: docker: container name already in use`,
    );
  });

  it('keeps credentials in the failure out of the answer', async () => {
    await project('p-secret');
    const recreateContainer = vi.fn(async () => {
      throw new Error('git fetch https://x-access-token:ghs_abcdef123456@github.com/o/r failed');
    });
    const res = await recreate(
      { provisioner: { provision: vi.fn(), recreateContainer } },
      'p-secret',
    );
    expect(res.statusCode).toBe(500);
    expect(res.json().error).not.toContain('ghs_abcdef123456');
  });
});

describe('runningDevServerNames', () => {
  it('names each running server once', async () => {
    const names = await runningDevServerNames(
      {
        listInstances: async () => [{ serverId: 'a' }, { serverId: 'a' }, { serverId: 'b' }],
        get: async (id) => ({ name: id === 'a' ? 'web' : 'api' }),
      },
      'p',
    );
    expect(names).toEqual(['web', 'api']);
  });

  it('leaves the names out when they cannot be read', async () => {
    const names = await runningDevServerNames(
      {
        listInstances: () => Promise.reject(new Error('down')),
        get: async () => undefined,
      },
      'p',
    );
    expect(names).toEqual([]);
  });
});
