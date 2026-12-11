import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configuredSafeMasterKeyPath } from './safe-master-key-path.js';
import { isMountPoint } from './safe-state-mount.js';

describe('Safe state mount detection', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'safe-mount-')));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const entry = (target: string) =>
    `36 35 98:0 / ${target} rw,noatime master:1 - ext4 /dev/root rw,errors=continue`;

  it('finds a volume or bind mount by its mount point, escapes included', async () => {
    const state = join(dir, 'gateway state');
    await mkdir(state);
    const table = [entry('/'), entry(state.replaceAll(' ', '\\040'))].join('\n');
    expect(await isMountPoint(state, async () => table)).toBe(true);
  });

  // A directory the image created, inside a mounted parent, is still not a volume.
  it('does not take a directory below a mount for the mount itself', async () => {
    const state = join(dir, 'state');
    await mkdir(state);
    expect(await isMountPoint(state, async () => [entry('/'), entry(dir)].join('\n'))).toBe(false);
  });

  it('falls back to the device when the mount table cannot be read', async () => {
    await mkdir(join(dir, 'state'));
    const unreadable = async () => {
      throw Object.assign(new Error('no proc'), { code: 'ENOENT' });
    };
    expect(await isMountPoint(join(dir, 'state'), unreadable)).toBe(false);
  });
});

describe('configured Safe master key path', () => {
  it('reads the same variable and default for the gateway and the host reset', () => {
    // The reset finds the registry beside this key; another default would reset nothing.
    expect(configuredSafeMasterKeyPath({})).toBe('/var/lib/verity-agent-gateway/safe-master.key');
    expect(configuredSafeMasterKeyPath({ VERITY_SAFE_MASTER_KEY_PATH: '/srv/key' })).toBe(
      '/srv/key',
    );
  });
});
