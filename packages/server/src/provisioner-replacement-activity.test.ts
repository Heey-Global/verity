import { randomUUID } from 'node:crypto';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { DockerClient } from './docker.js';
import { createProvisioner, fakeDocker } from './provisioner.test-helper.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterEach(async () => {
  await truncateAll(ctx.db);
});
afterAll(async () => ctx.close());

const RECONCILE = { initiator: { kind: 'system', trigger: 'sandbox_reconcile' } } as const;

/**
 * An automatic replacement whose image is prepared while a turn arrives, and a
 * probe that reports that turn as running unless the caller leaves it out.
 * Mirrors the incident after a Server update: the replacement built its image,
 * then deferred because of the turn, and the turn waited for the replacement.
 */
async function fixture(options: { running?: boolean } = {}) {
  const id = randomUUID();
  await ctx.store.upsertProject({
    id,
    owner: 'example-org',
    repo: 'example-repo',
    containerName: 'dev-example-org-example-repo',
    state: 'active',
  });
  await ctx.store.recordProjectImageRef(id, 'ghcr.io/heey-global/dev-base:previous', null);
  let preparing!: () => void;
  const prepared = new Promise<void>((resolve) => (preparing = resolve));
  let finishPull!: () => void;
  const pullImage = vi.fn(async () => {
    preparing();
    await new Promise<void>((resolve) => (finishPull = resolve));
  });
  const removeContainer = vi.fn(async () => {});
  const inspectContainer = vi.fn(async (name: string) => ({
    id: name,
    running: options.running ?? true,
    labels: { 'verity.project-id': id },
  })) as unknown as DockerClient['inspectContainer'];
  const { client: docker } = fakeDocker({
    pullImage,
    removeContainer,
    inspectContainer,
    createdContainerId: 'cid-recreated',
  });
  const provisioner = createProvisioner({
    store: ctx.store,
    db: ctx.db,
    docker,
    projectTokenMint: async () => 'tok',
    defaultImageRef: 'ghcr.io/heey-global/dev-base:2026.06',
    hostCloneRoot: '/var/lib/verity-dev',
    claudeConfigVolume: 'claude-config-verity',
    codexConfigVolume: 'codex-config-verity',
    git: vi.fn(async () => ({ stdout: '', stderr: '' })),
    isDirectory: (path) => !path.endsWith('/.devcontainer'),
  });
  const turns = new Set<string>();
  provisioner.attachProjectBusyProbe(async (_projectId, except) => ({
    observations: [...turns]
      .filter((session) => !except?.has(session))
      .map(() => ({ reason: 'turn' as const, source: 'busy_probe' as const })),
  }));
  const replacement = provisioner.recreateContainer(id, RECONCILE).then(
    () => undefined,
    (error: unknown) => error,
  );
  await prepared;
  return { id, provisioner, turns, finishPull, replacement, removeContainer };
}

describe('automatic sandbox replacement and waiting turns', () => {
  it('does not defer for a turn that waits for this replacement', async () => {
    const f = await fixture();
    f.turns.add('waiting-turn');
    // The turn finds its sandbox unusable and joins the replacement in flight.
    const repair = f.provisioner
      .repairSandboxForTurn(f.id, 'waiting-turn', undefined, {
        requireFreshAgentGatewayIdentity: true,
      })
      .catch(() => false);
    await vi.waitFor(() => expect(f.provisioner.isProjectProvisioning(f.id)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    f.finishPull();
    const outcome = await f.replacement;
    await repair;
    // Before, the replacement refused here and the turn kept waiting for it.
    expect(String(outcome)).not.toMatch(/automatic repair deferred/);
    expect(f.removeContainer).toHaveBeenCalled();
  });

  it('still defers for a turn that is running in the sandbox', async () => {
    const f = await fixture();
    f.turns.add('working-turn');
    f.finishPull();
    expect(String(await f.replacement)).toMatch(/automatic repair deferred/);
    expect(f.removeContainer).not.toHaveBeenCalled();
  });

  it('does not defer for activity reported while the container is stopped', async () => {
    const f = await fixture({ running: false });
    f.turns.add('turn-without-sandbox');
    f.finishPull();
    // Nothing runs in a stopped container, so there is nothing to interrupt.
    expect(String(await f.replacement)).not.toMatch(/automatic repair deferred/);
    expect(f.removeContainer).toHaveBeenCalled();
  });
});
