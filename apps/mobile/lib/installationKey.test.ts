import { createInstallationKeys, type InstallationKeyStorage } from './installationKey';

function memory(): InstallationKeyStorage & { items: Map<string, string>; failWrites: boolean } {
  const items = new Map<string, string>();
  const storage = {
    items,
    failWrites: false,
    read: async (key: string) => items.get(key) ?? null,
    write: async (key: string, value: string) => {
      if (storage.failWrites) throw new Error('storage unavailable');
      items.set(key, value);
    },
    random: () => Uint8Array.from({ length: 32 }, (_, i) => i + 1),
  };
  return storage;
}

describe('installation keys', () => {
  it('keeps one secret per server', async () => {
    const storage = memory();
    const keys = createInstallationKeys(storage);
    const first = await keys.installationSecret('srv_a');
    expect(await keys.installationSecret('srv_a')).toEqual(first);
    storage.random = () => new Uint8Array(32).fill(9);
    expect(await keys.installationSecret('srv_b')).not.toEqual(first);
  });

  it('creates one secret when asked twice at once', async () => {
    const storage = memory();
    let n = 0;
    storage.random = () => new Uint8Array(32).fill((n += 1));
    const keys = createInstallationKeys(storage);
    const [a, b] = await Promise.all([
      keys.installationSecret('srv_a'),
      keys.installationSecret('srv_a'),
    ]);
    expect(a).toEqual(b);
    expect(await keys.installationSecret('srv_a')).toEqual(a);
  });

  it('proves nothing when the secret cannot be kept', async () => {
    // A secret that is gone after the next launch would claim an installation
    // that no longer exists; pairing without a proof is the honest fallback.
    const storage = memory();
    storage.failWrites = true;
    const keys = createInstallationKeys(storage);
    expect(await keys.installationSecret('srv_a')).toBeNull();
    expect(
      await keys.enrollmentProof({
        serverId: 'srv_a',
        enrollmentId: 'e'.repeat(32),
        code: 'c'.repeat(43),
        browser: false,
        supported: true,
      }),
    ).toBeUndefined();
  });

  it('binds once per device entry and asks an older server again next time', async () => {
    const storage = memory();
    const keys = createInstallationKeys(storage);
    const bindInstallationKey = jest.fn().mockResolvedValue('unsupported');
    await keys.bindInstallationKeyOnce({ bindInstallationKey }, 'srv_a', 'device-1');
    await keys.bindInstallationKeyOnce({ bindInstallationKey }, 'srv_a', 'device-1');
    expect(bindInstallationKey).toHaveBeenCalledTimes(2);

    bindInstallationKey.mockResolvedValue('bound');
    await keys.bindInstallationKeyOnce({ bindInstallationKey }, 'srv_a', 'device-1');
    await keys.bindInstallationKeyOnce({ bindInstallationKey }, 'srv_a', 'device-1');
    expect(bindInstallationKey).toHaveBeenCalledTimes(3);

    // A new entry for this installation (paired by an older app) binds again.
    bindInstallationKey.mockResolvedValue('already-bound');
    await keys.bindInstallationKeyOnce({ bindInstallationKey }, 'srv_a', 'device-2');
    await keys.bindInstallationKeyOnce({ bindInstallationKey }, 'srv_a', 'device-2');
    expect(bindInstallationKey).toHaveBeenCalledTimes(4);
  });
});
