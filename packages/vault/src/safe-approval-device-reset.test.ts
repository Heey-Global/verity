import { access, link, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import {
  listApprovalDevices,
  requestApprovalDeviceReset,
  safeApprovalResetPath,
} from './safe-approval-devices.js';

it('does not log a host reset twice when its marker survives a restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-approval-reset-'));
  const path = join(root, 'registry.json');
  try {
    await requestApprovalDeviceReset({ path });
    const marker = safeApprovalResetPath(path);
    const retained = `${marker}.retained`;
    await link(marker, retained);
    const applied = await listApprovalDevices({ path });
    expect(applied.log.total).toBe(1);
    await rename(retained, marker);
    await link(marker, retained);
    expect(await listApprovalDevices({ path })).toEqual(applied);
    await expect(access(marker)).rejects.toThrow();
    // Keep the first inode allocated while a new host reset creates its marker.
    expect(await requestApprovalDeviceReset({ path })).toBe(true);
    const second = await listApprovalDevices({ path });
    expect(second.log.total).toBe(2);
    expect(second.log.entries[0]?.keyId).not.toBe(second.log.entries[1]?.keyId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
