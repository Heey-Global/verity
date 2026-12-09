import { createLocalSecretAccess } from './secret-access.js';
import { describe, expect, it, vi } from 'vitest';
import {
  createManagedDevServerSecretResolver,
  managedDevServerProviderSnapshot,
} from './managed-dev-server-secrets.js';
import { NO_DEV_SERVER_PLACEHOLDERS } from './managed-dev-server-placeholders.test-helper.js';

const bindings = [
  { secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' },
  { secretAlias: 'EXPO_TOKEN', env: 'OTHER_KEY' },
];

const projectBindings = (config = 'dev') => [
  {
    id: 'default',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'demo',
    dopplerConfig: config,
  },
];
const authority = (config = 'dev') =>
  managedDevServerProviderSnapshot(projectBindings(config), bindings).authority;

describe('managed dev server secret resolution', () => {
  it('resolves fresh project-scoped values for every start and zeroizes consumed buffers', async () => {
    const buffers: Uint8Array[] = [];
    let generation = 0;
    const resolveSecret = vi.fn<(input: { person: unknown }) => Promise<Uint8Array>>(async () => {
      const value = new TextEncoder().encode(`synthetic-key-${generation++}`);
      buffers.push(value);
      return value;
    });
    const resolve = createManagedDevServerSecretResolver({
      placeholders: NO_DEV_SERVER_PLACEHOLDERS,
      getProjectBindings: async () => projectBindings(),
      secretAccess: createLocalSecretAccess(resolveSecret),
    });
    expect(await resolve('p1', bindings, authority(), 'lena', 'instance-1')).toEqual([
      { env: 'API_KEY', value: 'synthetic-key-0' },
      { env: 'OTHER_KEY', value: 'synthetic-key-1' },
    ]);
    expect(await resolve('p1', bindings, authority(), 'lena', 'instance-1')).toEqual([
      { env: 'API_KEY', value: 'synthetic-key-2' },
      { env: 'OTHER_KEY', value: 'synthetic-key-3' },
    ]);
    expect(resolveSecret.mock.calls).toHaveLength(4);
    // The starter's connection resolves every secret, recovery included.
    expect(resolveSecret.mock.calls.map(([input]) => input.person)).toEqual(
      new Array(4).fill({ userId: 'lena' }),
    );
    expect(resolveSecret).toHaveBeenCalledWith({
      projectId: 'p1',
      connectionId: 'conn',
      dopplerProject: 'demo',
      dopplerConfig: 'dev',
      secretName: 'ATTENDEE_API_KEY',
      person: { userId: 'lena' },
    });
    expect(buffers.every((value) => value.every((byte) => byte === 0))).toBe(true);
  });

  it('returns no partial secret set and hides failures when a later alias cannot resolve', async () => {
    const first = new TextEncoder().encode('synthetic-sensitive-value');
    let count = 0;
    const resolve = createManagedDevServerSecretResolver({
      placeholders: NO_DEV_SERVER_PLACEHOLDERS,
      getProjectBindings: async () => projectBindings(),
      secretAccess: createLocalSecretAccess(async () => {
        if (count++ === 0) return first;
        throw new Error('synthetic-sensitive-value');
      }),
    });
    await expect(resolve('p1', bindings, authority(), 'lena', 'instance-1')).rejects.toThrow(
      'Could not resolve managed server secrets',
    );
    expect(first.every((byte) => byte === 0)).toBe(true);
  });

  it.each([new Uint8Array(), new Uint8Array([0]), new Uint8Array([255])])(
    'refuses values unsuitable for environment delivery',
    async (raw) => {
      const resolve = createManagedDevServerSecretResolver({
        placeholders: NO_DEV_SERVER_PLACEHOLDERS,
        getProjectBindings: async () => projectBindings(),
        secretAccess: createLocalSecretAccess(async () => raw),
      });
      await expect(
        resolve('p1', bindings.slice(0, 1), authority(), 'lena', 'instance-1'),
      ).rejects.toThrow('Could not resolve');
      expect(raw.every((byte) => byte === 0)).toBe(true);
    },
  );
});

it('rejects a changed provider before retrieving any secret', async () => {
  const resolveSecret = vi.fn(async () => new Uint8Array([65]));
  const resolve = createManagedDevServerSecretResolver({
    placeholders: NO_DEV_SERVER_PLACEHOLDERS,
    getProjectBindings: async () => [
      {
        id: 'default',
        connectionId: 'conn',
        isDefault: true,
        dopplerProject: 'demo',
        dopplerConfig: 'production',
      },
    ],
    secretAccess: createLocalSecretAccess(resolveSecret),
  });
  await expect(resolve('p1', bindings, authority('staging'), 'lena', 'instance-1')).rejects.toThrow(
    'Could not resolve',
  );
  expect(resolveSecret).not.toHaveBeenCalled();
});

it('discards and zeroizes values when the provider changes during resolution', async () => {
  const raw = Buffer.from('synthetic');
  let config = 'staging';
  const resolve = createManagedDevServerSecretResolver({
    placeholders: NO_DEV_SERVER_PLACEHOLDERS,
    getProjectBindings: async () => [
      {
        id: 'default',
        connectionId: 'conn',
        isDefault: true,
        dopplerProject: 'demo',
        dopplerConfig: config,
      },
    ],
    secretAccess: createLocalSecretAccess(async () => {
      config = 'production';
      return raw;
    }),
  });
  await expect(
    resolve('p1', bindings.slice(0, 1), authority('staging'), 'lena', 'instance-1'),
  ).rejects.toThrow('Could not resolve');
  expect(raw.every((byte) => byte === 0)).toBe(true);
});

describe('managed dev server secret auditing', () => {
  it('records the started-by person and secret names, and starts nothing when the record fails', async () => {
    const uses: unknown[] = [];
    const resolve = createManagedDevServerSecretResolver({
      placeholders: NO_DEV_SERVER_PLACEHOLDERS,
      getProjectBindings: async () => projectBindings(),
      secretAccess: createLocalSecretAccess(
        async () => new TextEncoder().encode('synthetic-key'),
        async (use) => {
          uses.push(use);
        },
      ),
    });
    await resolve('p1', bindings, authority(), 'lena', 'instance-1');
    expect(uses).toEqual([
      {
        projectId: 'p1',
        person: { userId: 'lena' },
        references: ['ATTENDEE_API_KEY', 'EXPO_TOKEN'],
        delivery: 'dev-server',
        // The sources it was resolved against, so built-in secrets are recorded too.
        sources: expect.any(Array),
      },
    ]);
    // A server started without its audit record would be an unattributed secret use.
    const failing = createManagedDevServerSecretResolver({
      placeholders: NO_DEV_SERVER_PLACEHOLDERS,
      getProjectBindings: async () => projectBindings(),
      secretAccess: createLocalSecretAccess(
        async () => new TextEncoder().encode('synthetic-key'),
        async () => {
          throw new Error('audit unavailable');
        },
      ),
    });
    await expect(failing('p1', bindings, authority(), 'lena', 'instance-1')).rejects.toThrow(
      'No server was started',
    );
  });
});
