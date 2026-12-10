import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { safeApprovalFingerprint } from './safe-approval-devices.js';
import { createSafeKeyring } from './safe-keyring.js';
import { answerEmergencyFrame } from './secret-safe-emergency.js';

it('persists a manual stop when the protection registry has used its own space', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  try {
    const entry = {
      projectId: 'project',
      secretId: 'a'.repeat(128),
      protection: 'device',
      version: 1,
      valueSha256: 'a'.repeat(64),
      revision: Buffer.alloc(16).toString('base64url'),
    };
    const state = {
      format: 1,
      safe: safeApprovalFingerprint(keyring.importKey.publicKey),
      protections: [],
      devices: [],
      consumed: [],
      log: { since: new Date().toISOString(), total: 0, entries: [] },
    };
    const size = 2 * 1024 * 1024;
    const overhead = Buffer.byteLength(JSON.stringify(state));
    const perEntry = Buffer.byteLength(JSON.stringify(entry)) + 1;
    const count = Math.floor((size - overhead) / perEntry);
    const protections = Array.from({ length: count }, (_value, index) => ({
      ...entry,
      secretId: `${index}`.padStart(128, 'a'),
    }));
    const almostFull = JSON.stringify({ ...state, protections });
    await writeFile(approvalStatePath, almostFull);
    const projectId = 'p'.repeat(128);
    const personId = 'a'.repeat(128);
    expect(
      await answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'stop', projectId, personId },
        },
        { approvalStatePath, keyring },
      ),
    ).toMatchObject({
      state: { stopped: true, sequence: 1 },
    });
    expect(
      await answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'status', projectId },
        },
        { approvalStatePath, keyring },
      ),
    ).toMatchObject({
      state: { stopped: true, sequence: 1 },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
