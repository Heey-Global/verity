import { expect, it, vi } from 'vitest';
import {
  LEASE_MIN_AGE_MS,
  parseInventory,
  parseLeases,
  planLeaseSweep,
  sweepContainerdLeases,
} from './containerd-leases.js';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const IMAGE = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;

it('parses ctr lease listings and ignores what it cannot read', () => {
  expect(
    parseLeases(
      [
        'ID                    CREATED AT                LABELS',
        'old-stale             2026-10-20T10:55:38+02:00 -',
        'expiring              2026-10-20T10:55:38+02:00 containerd.io/gc.expire=2026-10-20T11:55:38Z',
        'broken                not-a-date                -',
        'TOTAL 3 2 1389',
      ].join('\n'),
    ),
  ).toEqual([
    { id: 'old-stale', createdAt: Date.parse('2026-10-20T10:55:38+02:00'), labels: [] },
    {
      id: 'expiring',
      createdAt: Date.parse('2026-10-20T10:55:38+02:00'),
      labels: ['containerd.io/gc.expire=2026-10-20T11:55:38Z'],
    },
  ]);
  expect(() => parseInventory('old 2026-10-20T10:55:38Z -')).toThrow('incomplete');
});

it('retires only unlabeled leases past the minimum age', () => {
  const lease = (id: string, ageMs: number, labels: string[] = []) => ({
    id,
    createdAt: NOW - ageMs,
    labels,
  });
  expect(
    planLeaseSweep(
      [
        lease('stale', LEASE_MIN_AGE_MS + 1),
        // A pull or build still running is younger than the window.
        lease('running', 60_000),
        // An expiry or purpose label means someone owns the lease's lifetime.
        lease('owned', 10 * LEASE_MIN_AGE_MS, ['containerd.io/gc.expire=x']),
        lease('older', 2 * LEASE_MIN_AGE_MS),
      ],
      NOW,
    ),
  ).toEqual(['older', 'stale']);
});

function docker(outputs: string[], status = 0) {
  const commands: string[][] = [];
  const specs: Record<string, unknown>[] = [];
  return {
    commands,
    specs,
    client: {
      createContainer: vi.fn(async (spec: Record<string, unknown>) => {
        specs.push(spec);
        commands.push([...(spec.entrypoint as string[]), ...(spec.command as string[])]);
        return { id: `c${commands.length}` };
      }),
      startContainer: vi.fn(async () => {}),
      waitContainer: vi.fn(async () => status),
      containerLogs: vi.fn(async () => outputs.shift() ?? ''),
      removeContainer: vi.fn(async () => {}),
    },
  };
}

it('lists, then deletes stale leases through a confined helper container', async () => {
  const d = docker([
    'stale-a 2026-10-20T10:55:38+02:00 -\nstale-b 2026-11-27T14:40:30+01:00 -\nfresh 2026-12-19T11:00:00Z -\nTOTAL 4 3 1389\n',
    '',
  ]);
  const report = await sweepContainerdLeases({ docker: d.client as never, image: IMAGE, now: NOW });
  expect(report).toMatchObject({
    state: 'complete',
    leases: 4,
    unlabeled: 3,
    snapshots: 1389,
    deleted: 2,
    oldestUnlabeledAt: '2026-10-20T08:55:38.000Z',
  });
  expect(d.commands[1]).toEqual([
    'ctr',
    '--address',
    '/run/containerd/containerd.sock',
    '--namespace',
    'moby',
    'leases',
    'delete',
    'stale-a',
    'stale-b',
  ]);
  // The helper sees the containerd socket and nothing else of the host.
  for (const spec of d.specs)
    expect(spec).toMatchObject({
      binds: ['/run/containerd/containerd.sock:/run/containerd/containerd.sock'],
      network: 'none',
      readOnlyRootfs: true,
      capDrop: ['ALL'],
    });
  expect(d.client.removeContainer).toHaveBeenCalledTimes(2);
});

it('deletes nothing in a dry run, without a pinned image, or when the listing fails', async () => {
  const dry = docker(['stale 2026-10-20T10:55:38Z -\nTOTAL 1 1 5\n']);
  expect(
    await sweepContainerdLeases({
      docker: dry.client as never,
      image: IMAGE,
      now: NOW,
      dryRun: true,
    }),
  ).toMatchObject({ deleted: 1, dryRun: true });
  expect(dry.commands).toHaveLength(1);

  const unpinned = docker([]);
  expect(
    await sweepContainerdLeases({
      docker: unpinned.client as never,
      image: 'verity:latest',
      now: NOW,
    }),
  ).toMatchObject({ state: 'unavailable', deleted: 0 });
  expect(unpinned.commands).toHaveLength(0);

  const failing = docker(['ctr: failed to dial'], 1);
  const report = await sweepContainerdLeases({
    docker: failing.client as never,
    image: IMAGE,
    now: NOW,
  });
  expect(report).toMatchObject({ state: 'failed', deleted: 0 });
  expect(report.error).toContain('failed to dial');
  expect(failing.client.removeContainer).toHaveBeenCalledTimes(1);
});

// The inventory runs as a shell script inside the helper; a quoting slip there
// would only surface on a production host.
it.skipIf(process.platform === 'win32')(
  'runs its inventory script against ctr output',
  async () => {
    const { mkdtemp, writeFile, chmod, rm } = await import('node:fs/promises');
    const { execFileSync } = await import('node:child_process');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { INVENTORY } = await import('./containerd-leases.js');
    const bin = await mkdtemp(join(tmpdir(), 'ctr-'));
    try {
      await writeFile(
        join(bin, 'ctr'),
        [
          '#!/bin/sh',
          'case "$*" in',
          '  *"leases ls"*) printf "ID CREATED AT LABELS\\nb 2026-11-27T14:40:30+01:00 -\\na 2026-10-20T10:55:38+02:00 -\\nc 2026-10-01T00:00:00Z k=v\\n" ;;',
          '  *"snapshots ls"*) printf "KEY PARENT KIND\\ns1 - Committed\\ns2 s1 Active\\n" ;;',
          'esac',
        ].join('\n'),
      );
      await chmod(join(bin, 'ctr'), 0o755);
      const output = execFileSync('sh', ['-c', INVENTORY], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      });
      const inventory = parseInventory(output);
      expect(inventory).toMatchObject({ total: 3, unlabeled: 2, snapshots: 2 });
      // Oldest first, labeled leases left out.
      expect(inventory.leases.map((lease) => lease.id)).toEqual(['a', 'b']);
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  },
);
