import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createSafeDecoyKeeper,
  installSafeDecoys,
  type SafeDecoyDeps,
} from './safe-decoy-routes.js';

type Row = { id: string; projectId: string; name: string; version: number };

/** An in-memory stand-in for the parts of the store the trap uses. */
function fakeStore() {
  const secrets: Row[] = [{ id: 'real', projectId: 'shop', name: 'STRIPE_BACKUP_KEY', version: 1 }];
  const decoys = new Map<
    string,
    { secretId: string | null; turnedOff: { by: string; at: string } | null }
  >();
  const store = {
    getProject: async (id: string) => (id === 'shop' ? { id } : undefined),
    hasProjectPermission: async (userId: string) => userId === 'manager',
    safeSecrets: {
      list: async (projectId: string) => secrets.filter((row) => row.projectId === projectId),
      listAvailable: async (projectId: string) =>
        secrets.filter((row) => row.projectId === projectId),
      get: async (projectId: string, id: string) =>
        secrets.find((row) => row.projectId === projectId && row.id === id),
      ownerKey: async () => ({ keyId: 'key-shop', wrapped: 'wrapped' }),
      create: async (input: Row & { record: (tx: unknown, row: Row) => Promise<void> }) => {
        const row = { id: input.id, projectId: input.projectId, name: input.name, version: 1 };
        secrets.push(row);
        await input.record(undefined, row);
        return row;
      },
      delete: async (input: {
        projectId: string;
        id: string;
        record: (tx: unknown, row: Row) => Promise<void>;
      }) => {
        const index = secrets.findIndex((row) => row.id === input.id);
        if (index < 0) throw new Error(`no secret ${input.id}`);
        const [row] = secrets.splice(index, 1);
        // As the foreign key does: a deleted trap leaves the project without one.
        for (const decoy of decoys.values()) if (decoy.secretId === input.id) decoy.secretId = null;
        await input.record(undefined, row!);
        return row;
      },
    },
    safeDecoys: {
      get: async (projectId: string) => {
        const decoy = decoys.get(projectId);
        return decoy === undefined ? undefined : { projectId, ...decoy };
      },
      projectsWithoutDecoy: async () =>
        [...new Set(secrets.map((row) => row.projectId))].filter(
          (projectId) => decoys.get(projectId) === undefined,
        ),
      recordCreated: async (_tx: unknown, projectId: string, secretId: string) => {
        decoys.set(projectId, { secretId, turnedOff: null });
      },
      turnOff: async (_tx: unknown, projectId: string, by: string) => {
        decoys.set(projectId, {
          secretId: null,
          turnedOff: { by, at: '2026-12-13T10:00:00.000Z' },
        });
      },
      turnOn: async (projectId: string) => decoys.delete(projectId),
    },
  };
  return { store, secrets, decoys };
}

function setup(
  options: { devices?: number; doppler?: readonly string[] | undefined; disarmed?: boolean } = {},
) {
  const fake = fakeStore();
  const protection = vi.fn(async (input: { approval?: unknown }) => ({
    protection:
      input.approval === undefined && !options.disarmed ? ('canary' as const) : ('none' as const),
  }));
  let traps = 0;
  const decoy = vi.fn(async () => ({
    secretId: `trap-${(traps += 1)}`,
    ownerKey: { keyId: 'key-shop', wrapped: 'wrapped' },
    sealed: { keyId: 'key-shop', nonce: 'AAAAAAAAAAAAAAAAAAAAAA', ciphertext: 'YWJj' },
  }));
  const deps = {
    store: fake.store,
    safe: { decoy, decoyAvailable: async () => true, protection },
    approvalDevices: {
      list: async () => ({ devices: Array.from({ length: options.devices ?? 1 }) }),
    },
    dopplerNames: async () => ('doppler' in options ? options.doppler : []),
    record: () => async () => undefined,
  } as unknown as SafeDecoyDeps;
  return { ...fake, deps, decoy, protection };
}

describe('the trap secret Verity sets up (ADR 0038)', () => {
  it('sets one up in a project with secrets, under a name no secret there uses', async () => {
    const { deps, decoy, secrets, decoys } = setup({ doppler: ['GITHUB_ADMIN_TOKEN'] });
    await createSafeDecoyKeeper(deps).sweep();
    // STRIPE_BACKUP_KEY is a real secret here, GITHUB_ADMIN_TOKEN a Doppler name that a
    // bare name would also reach: a trap under either would catch real work.
    expect(decoy).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'shop', name: 'AWS_ROOT_SECRET_ACCESS_KEY' }),
    );
    const trap = secrets.find((row) => row.name === 'AWS_ROOT_SECRET_ACCESS_KEY')!;
    expect(decoys.get('shop')).toEqual({ secretId: trap.id, turnedOff: null });
    await createSafeDecoyKeeper(deps).sweep();
    expect(decoy).toHaveBeenCalledOnce();
  });

  it('waits a day after a failed setup, which may have left a canary in the Safe', async () => {
    const { deps, decoy, store } = setup();
    const create = vi
      .spyOn(store.safeSecrets, 'create')
      .mockRejectedValueOnce(new Error('database unavailable'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let clock = 0;
    const keeper = createSafeDecoyKeeper(deps, () => clock);
    expect(await keeper.ensure('shop')).toBe(false);
    clock += 60 * 60_000;
    expect(await keeper.ensure('shop')).toBe(false);
    expect(decoy).toHaveBeenCalledOnce();
    clock += 24 * 60 * 60_000;
    expect(await keeper.ensure('shop')).toBe(true);
    expect(logged).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('sets none up without an approval device, which a stop needs to be lifted', async () => {
    const { deps, decoy } = setup({ devices: 0 });
    await createSafeDecoyKeeper(deps).sweep();
    expect(decoy).not.toHaveBeenCalled();
  });

  it('waits for a person when the Doppler names a trap could shadow cannot be read', async () => {
    const { deps, decoy } = setup({ doppler: undefined });
    await createSafeDecoyKeeper(deps).sweep();
    expect(decoy).not.toHaveBeenCalled();
  });
});

describe('turning the trap off and on', () => {
  let app: FastifyInstance;
  beforeEach(() => {
    app = Fastify();
    app.decorateRequest('localUserId', null);
    app.addHook('onRequest', (request, _reply, done) => {
      request.localUserId = request.headers['x-test-user']?.toString() ?? null;
      done();
    });
  });
  afterEach(() => app.close());

  const signedOff = (secretId: string) => ({
    approval: {
      statement: {
        v: 1,
        kind: 'protection',
        projectId: 'shop',
        secretId,
        protection: 'none',
        safe: 'a'.repeat(64),
        approvalId: 'A'.repeat(22),
        deviceKeyId: 'b'.repeat(64),
        issuedAt: '2026-12-13T08:00:00Z',
        expiresAt: '2026-12-13T08:02:00Z',
        current: { version: 1, valueSha256: 'c'.repeat(64) },
        revision: `${'B'.repeat(21)}A`,
      },
      signature: 'A'.repeat(86),
    },
  });

  it('never counts the trap as off on a signature the Safe could not check', async () => {
    // The Safe holds no canary for it anymore (a lost reply, a reset Safe), so it has
    // nothing to check this signature against.
    const { deps, protection, secrets, decoys } = setup({ disarmed: true });
    installSafeDecoys(app, deps);
    const url = '/projects/shop/safe-secrets/decoy';
    const as = { 'x-test-user': 'manager' };
    const { secretId } = (await app.inject({ method: 'GET', url, headers: as })).json<{
      secretId: string;
    }>();
    const off = await app.inject({
      method: 'DELETE',
      url,
      headers: as,
      payload: signedOff(secretId),
    });
    expect(off.statusCode).toBe(409);
    expect(protection).not.toHaveBeenCalledWith(
      expect.objectContaining({ approval: expect.anything() }),
    );
    expect(secrets.some((row) => row.id === secretId)).toBe(false);
    expect(decoys.get('shop')?.turnedOff ?? null).toBeNull();
  });

  it('removes the trap only with a signed off for it, and sets none up again until on', async () => {
    const { deps, decoy, protection, secrets, decoys } = setup();
    installSafeDecoys(app, deps);
    const url = '/projects/shop/safe-secrets/decoy';
    const as = { 'x-test-user': 'manager' };
    const shown = await app.inject({ method: 'GET', url, headers: as });
    expect(shown.json()).toMatchObject({ state: 'on', name: 'AWS_ROOT_SECRET_ACCESS_KEY' });
    const { secretId } = shown.json<{ secretId: string }>();
    expect(
      (await app.inject({ method: 'GET', url, headers: { 'x-test-user': 'coder' } })).statusCode,
    ).toBe(403);

    // A statement for another secret must not take the trap down.
    const other = await app.inject({
      method: 'DELETE',
      url,
      headers: as,
      payload: signedOff('real'),
    });
    expect(other.statusCode).toBe(409);
    expect(protection).not.toHaveBeenCalled();

    const off = await app.inject({
      method: 'DELETE',
      url,
      headers: as,
      payload: signedOff(secretId),
    });
    expect(off.json()).toMatchObject({ state: 'off', turnedOff: { by: 'manager' } });
    expect(protection).toHaveBeenLastCalledWith(
      expect.objectContaining({ secretId, approval: expect.anything() }),
    );
    expect(secrets.some((row) => row.id === secretId)).toBe(false);
    await createSafeDecoyKeeper(deps).sweep();
    expect(decoy).toHaveBeenCalledOnce();

    const on = await app.inject({ method: 'POST', url, headers: as });
    expect(on.json()).toMatchObject({ state: 'on' });
    expect(decoy).toHaveBeenCalledTimes(2);
    expect(decoys.get('shop')?.turnedOff).toBeNull();
  });
});
