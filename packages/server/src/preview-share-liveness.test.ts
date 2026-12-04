import { describe, expect, it, vi } from 'vitest';
import type { PublicPreviewShareRecord } from '@verity/store';
import { DockerError, type ContainerInspect, type DockerContainerSummary } from './docker.js';
import {
  livePublicShares,
  sweepEndedConnectors,
  sweepOrphanedConnectors,
} from './preview-share-liveness.js';

const share = (id: string, state: string, connector?: string) =>
  ({
    id,
    projectId: 'p',
    state,
    connectorContainerId: connector ?? null,
    connectorContainerName: `verity-preview-${id}`,
  }) as unknown as PublicPreviewShareRecord;

function deps(
  shares: PublicPreviewShareRecord[],
  connectors: Record<string, Partial<ContainerInspect> | Error>,
  containers: DockerContainerSummary[] = [],
) {
  return {
    store: { listPublicPreviewShares: vi.fn(async () => shares) },
    docker: {
      inspectContainer: vi.fn(async (id: string) => {
        const value = connectors[id];
        if (value === undefined) throw new DockerError({ kind: 'container_not_found', id });
        if (value instanceof Error) throw value;
        return value as ContainerInspect;
      }),
      removeContainer: vi.fn<(id: string) => Promise<void>>(async () => undefined),
      listContainers: vi.fn(async () => containers),
    },
  };
}

// A link whose sandbox stopped keeps an offline connector for up to 30 days.
// Counting its record as a preview held a sleeping project's every worktree,
// stopped sandbox and cache helper for that long.
describe('live public shares', () => {
  it('counts only connectors that can reach the project', async () => {
    const connectorsByName: Record<string, Partial<ContainerInspect>> = {};
    const d = deps(
      [
        share('online', 'active', 'c-online'),
        share('offline', 'active', 'c-offline'),
        share('missing', 'active', 'c-missing'),
        share('stopped', 'active', 'c-stopped'),
        share('restarting', 'active', 'c-restarting'),
        share('creating', 'creating'),
        share('unreadable', 'active', 'c-unreadable'),
        share('revoked', 'revoked', 'c-online'),
      ],
      Object.assign(connectorsByName, {
        'c-online': { running: true, env: ['VERITY_PREVIEW_TARGET_ORIGIN=http://x:3000'] },
        'c-offline': { running: true, env: ['VERITY_PREVIEW_OFFLINE=1'] },
        'c-stopped': { running: false, env: [] },
        'c-restarting': { running: false, status: 'restarting', env: [] },
        'c-unreadable': new DockerError({ kind: 'other', status: 500, message: 'daemon' }),
      }),
    );
    d.store.listPublicPreviewShares.mockResolvedValueOnce([
      ...(await d.store.listPublicPreviewShares()),
      share('recreated', 'active', 'c-old-id'),
    ]);
    connectorsByName['verity-preview-recreated'] = { running: true, env: [] };
    const live = await livePublicShares(d, 'p');
    // Transitional and unreadable shares fail closed; a restarting connector
    // serves again moments later.
    // A connector recreated under its name before the record learnt its new id
    // is found by name.
    expect(live.map((s) => s.id)).toEqual([
      'online',
      'restarting',
      'creating',
      'unreadable',
      'recreated',
    ]);
  });
});

describe('orphaned connectors', () => {
  const connector = (id: string, shareId: string): DockerContainerSummary => ({
    id,
    imageId: 'sha256:connector',
    labels: {
      'verity.component': 'public-preview-connector',
      'verity.public-preview-share-id': shareId,
    },
  });
  it('removes connectors whose recorded share ended and keeps active or unknown ones', async () => {
    const d = deps(
      [share('active', 'active'), share('creating', 'creating'), share('ended', 'revoked')],
      {},
      [
        connector('keep-1', 'active'),
        connector('keep-2', 'creating'),
        connector('ended', 'ended'),
        connector('vanished', 'no-record'),
        { id: 'relay', imageId: 'sha256:r', labels: { 'verity.component': 'project-relay' } },
      ],
    );
    // No record: possibly another installation's connector on a shared daemon.
    expect(await sweepOrphanedConnectors(d)).toEqual(['ended']);
    expect(d.docker.removeContainer.mock.calls.map(([id]) => id)).toEqual(['ended']);
  });
  it('lists containers before shares so a connector created meanwhile is never orphaned', async () => {
    const order: string[] = [];
    const d = deps([share('new', 'creating')], {}, [connector('c', 'new')]);
    d.docker.listContainers.mockImplementation(async () => {
      order.push('containers');
      return [connector('c', 'new')];
    });
    d.store.listPublicPreviewShares.mockImplementation(async () => {
      order.push('shares');
      return [share('new', 'creating')];
    });
    expect(await sweepOrphanedConnectors(d)).toEqual([]);
    expect(order).toEqual(['containers', 'shares']);
  });
});

// One stuck connector made every public-preview reconcile throw, even when
// every share had been reconciled.
it('reports a failed connector sweep without failing reconcile', async () => {
  const d = deps([], {});
  d.docker.listContainers.mockRejectedValueOnce(new Error('daemon'));
  const warn = vi.fn();
  await expect(sweepEndedConnectors({ ...d, log: { warn } })).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
});
