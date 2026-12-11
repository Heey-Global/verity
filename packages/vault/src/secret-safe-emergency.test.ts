import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { safeApprovalFingerprint } from './safe-approval-devices.js';
import {
  listCanaryAlerts,
  publishCanaryAlerts,
  restoreCanaryAlerts,
} from './safe-canary-outbox.js';
import { createSafeKeyring } from './safe-keyring.js';
import {
  assertSecretSafeOperation,
  issueSecretPlaceholder,
  releaseSecretValue,
  startSecretHttpServer,
  useSecretHttp,
} from './secret-http-service.js';
import { assertResealAllowed } from './secret-safe-protection.js';
import {
  answerEmergencyFrame,
  assertEmergencyUse,
  createEmergencyUseFences,
} from './secret-safe-emergency.js';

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

it('fails closed across restarts if the reserved stop storage cannot record another stop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-capacity-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  try {
    const stopped = { projectId: 'p'.repeat(128), stopped: false, lastSequence: 1 };
    const incident = {
      projectId: 'original',
      ownerProjectId: 'original',
      usedInProjectId: 'original',
      sequence: 1,
      secretId: 'canary',
      at: new Date().toISOString(),
    };
    await publishCanaryAlerts(approvalStatePath, 0, [incident]);
    const emergency = { stops: [], recent: [incident], pending: [], total: 1 };
    const room = 2 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(emergency));
    const count = Math.floor(room / (Buffer.byteLength(JSON.stringify(stopped)) + 1));
    await writeFile(
      approvalStatePath,
      JSON.stringify({
        format: 1,
        safe: safeApprovalFingerprint(keyring.importKey.publicKey),
        protections: [],
        emergency: {
          ...emergency,
          stops: Array.from({ length: count }, (_value, index) => ({
            ...stopped,
            projectId: `${index}`.padStart(128, 'p'),
          })),
        },
        devices: [],
        consumed: [],
        log: { since: new Date().toISOString(), total: 0, entries: [] },
      }),
    );
    const projectId = 'new-project';
    await expect(
      answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'stop', projectId, personId: 'a'.repeat(128) },
        },
        { approvalStatePath, keyring },
      ),
    ).rejects.toMatchObject({ name: 'SafeApprovalStateDamagedError' });
    await expect(
      answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'status', projectId },
        },
        { approvalStatePath, keyring: createSafeKeyring(new Uint8Array(32).fill(1)) },
      ),
    ).rejects.toMatchObject({ name: 'SafeApprovalStateDamagedError' });
    expect(
      await answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'incidents' },
        },
        { approvalStatePath, keyring },
      ),
    ).toMatchObject({
      incidents: [{ projectId: 'original', cursor: 1 }],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('continues refusing use after restarting with an unresolved stop-write marker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-pending-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  try {
    await writeFile(`${approvalStatePath}.stop-pending`, 'a'.repeat(64));
    await expect(
      answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'status', projectId: 'project' },
        },
        { approvalStatePath, keyring },
      ),
    ).rejects.toMatchObject({ name: 'SafeApprovalStateDamagedError' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('bounds outbox storage without rejecting a new stop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-outbox-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const outbox = `${approvalStatePath}.canary-alerts`;
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  const context = { approvalStatePath, keyring };
  try {
    await mkdir(outbox);
    for (let cursor = 1; cursor <= 1024; cursor += 1) {
      await writeFile(join(outbox, `${cursor}.json`), '{}');
    }
    await expect(
      publishCanaryAlerts(approvalStatePath, 1024, [
        {
          projectId: 'project',
          sequence: 1,
          at: new Date().toISOString(),
          secretId: 'canary',
          ownerProjectId: 'project',
          usedInProjectId: 'project',
        },
      ]),
    ).rejects.toMatchObject({ reason: 'busy' });
    for (let cursor = 1; cursor <= 64; cursor += 1) {
      await rm(join(outbox, `${cursor}.json`));
      await writeFile(join(outbox, `${cursor + 1024}.json`), '{}');
    }
    const published = {
      cursor: 65,
      sequence: 65,
      projectId: 'published',
      at: new Date().toISOString(),
      ownerProjectId: 'project',
      usedInProjectId: 'published',
      secretId: 'canary',
    };
    await writeFile(join(outbox, '65.json'), JSON.stringify(published));
    const missing = Array.from({ length: 64 }, (_value, index) => ({
      ...published,
      cursor: index + 1,
      sequence: index + 1,
      projectId: `pending-${index}`,
    }));
    expect(
      await restoreCanaryAlerts(approvalStatePath, {
        total: 1088,
        recent: [],
        pending: [published, ...missing],
      }),
    ).toEqual(missing);
    expect(
      await answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'stop', projectId: 'project', personId: 'manager' },
        },
        context,
      ),
    ).toMatchObject({ state: { stopped: true, sequence: 1 } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refuses Doppler release if the configured Safe key cannot be loaded after a stop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-key-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const socketPath = join(root, 'secret-http.sock');
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  try {
    await answerEmergencyFrame(
      {
        type: 'emergency-stop',
        request: { action: 'stop', projectId: 'project', personId: 'manager' },
      },
      { approvalStatePath, keyring },
    );
    const resolveSecret = vi.fn(async () => Buffer.from('doppler-fixture'));
    const source = {
      dopplerProject: 'doppler',
      dopplerConfig: 'production',
      secretName: 'TOKEN',
      token: 'test-token',
    };
    const release = (requireProtection = false) =>
      releaseSecretValue({ socketPath, projectId: 'project', requireProtection, source });
    const server = await startSecretHttpServer({ socketPath, approvalStatePath, resolveSecret });
    try {
      await expect(assertSecretSafeOperation(socketPath, 'release')).rejects.toMatchObject({
        name: 'SecretSafeUnavailableError',
      });
      await expect(release()).rejects.toMatchObject({ reason: 'unavailable' });
      expect(resolveSecret).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
    const fresh = await startSecretHttpServer({ socketPath, keyring, resolveSecret });
    try {
      await expect(release(true)).rejects.toMatchObject({ reason: 'unavailable' });
      const authorize = vi.fn(async () => true);
      await expect(
        useSecretHttp({
          socketPath,
          projectId: 'project',
          requireProtection: true,
          request: {
            method: 'GET',
            url: 'https://api.example.com/',
            secretAlias: 'TOKEN',
            auth: { kind: 'static', header: 'Authorization', scheme: 'Bearer' },
          },
          secrets: [{ reference: 'TOKEN', ...source }],
          authorize,
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(
        issueSecretPlaceholder({
          socketPath,
          requireProtection: true,
          request: {
            purpose: 'cli',
            projectId: 'project',
            peerFingerprint: 'a'.repeat(64),
            destinations: ['api.example.com'],
            ttlSeconds: 900,
          },
          source,
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(authorize).not.toHaveBeenCalled();
      expect(resolveSecret).not.toHaveBeenCalled();
      await expect(release()).resolves.toEqual(Buffer.from('doppler-fixture'));
      expect(resolveSecret).toHaveBeenCalledOnce();
    } finally {
      await fresh.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('quarantines an unreadable alert after its audit copy expires', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-damaged-alert-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const outbox = `${approvalStatePath}.canary-alerts`;
  try {
    await mkdir(outbox);
    await writeFile(join(outbox, '1.json'), '{damaged');
    expect(await listCanaryAlerts(approvalStatePath, 0, 2, new Set(), 2, new Map())).toEqual({
      incidents: [],
      nextAfter: 1,
    });
    await expect(readFile(join(outbox, '1.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(outbox, 'last-damaged-alert'), 'utf8')).toBe('{damaged');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('recovers alerts for every affected project after publication fails through audit rollover', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-rollover-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const outbox = `${approvalStatePath}.canary-alerts`;
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  const context = { approvalStatePath, keyring };
  const secret = { id: 'canary', projectId: 'owner' };
  try {
    await writeFile(
      approvalStatePath,
      JSON.stringify({
        format: 1,
        safe: safeApprovalFingerprint(keyring.importKey.publicKey),
        protections: [
          {
            projectId: 'owner',
            secretId: 'canary',
            protection: 'canary',
            version: 1,
            valueSha256: 'a'.repeat(64),
            revision: Buffer.alloc(16).toString('base64url'),
          },
        ],
        devices: [],
        consumed: [],
        log: { since: new Date().toISOString(), total: 0, entries: [] },
      }),
    );
    await expect(
      assertResealAllowed(context, {
        ...secret,
        version: 1,
        keyId: 'owner-key',
        nonce: '',
        ciphertext: '',
      }),
    ).rejects.toMatchObject({ reason: 'approval-required' });
    expect(
      await answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'status', projectId: 'owner' },
        },
        context,
      ),
    ).toMatchObject({ state: { stopped: false, lastSequence: 0 } });
    await writeFile(outbox, 'blocked');
    await expect(assertEmergencyUse(context, 'original', [secret])).rejects.toMatchObject({
      reason: 'canary-triggered',
    });
    for (let attempt = 0; attempt < 35; attempt += 1) {
      await expect(assertEmergencyUse(context, 'repeating', [secret])).rejects.toMatchObject({
        reason: 'canary-triggered',
      });
    }
    await rm(outbox);
    const received = [];
    let after: number | undefined;
    for (let poll = 0; poll < 12; poll++) {
      const page = await answerEmergencyFrame(
        {
          type: 'emergency-stop',
          request: { action: 'incidents', after },
        },
        context,
      );
      expect(page?.through).toBe(72);
      received.push(...(page?.incidents ?? []));
      after = page?.nextAfter;
      if (after === undefined) break;
    }
    expect(received).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: 'original', sequence: 1 }),
        expect.objectContaining({ projectId: 'repeating', sequence: 35 }),
        expect.objectContaining({ projectId: 'owner', sequence: 36 }),
      ]),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('publishes the activation link before clearing a committed stop marker after a crash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vse-stop-crash-'));
  const approvalStatePath = join(root, 'safe-approvals.json');
  const staged = `${approvalStatePath}.protection`;
  const keyring = createSafeKeyring(new Uint8Array(32).fill(1));
  const context = { approvalStatePath, keyring };
  const frame = { type: 'emergency-stop', request: { action: 'status', projectId: 'project' } };
  try {
    await mkdir(staged);
    const since = new Date().toISOString();
    const text = JSON.stringify({
      format: 1,
      safe: safeApprovalFingerprint(keyring.importKey.publicKey),
      protections: [],
      emergency: {
        stops: [
          {
            projectId: 'project',
            stopped: true,
            sequence: 1,
            since,
            cause: { kind: 'manual', personId: 'manager' },
          },
        ],
        recent: [],
        pending: [],
        total: 0,
      },
      devices: [],
      consumed: [],
      log: { since, total: 0, entries: [] },
    });
    await writeFile(join(staged, 'state.json'), text);
    await writeFile(
      `${approvalStatePath}.stop-pending`,
      createHash('sha256').update(text).digest('hex'),
    );
    expect(await answerEmergencyFrame(frame, context)).toMatchObject({
      state: { stopped: true, sequence: 1 },
    });
    expect(await readlink(approvalStatePath)).toBe('safe-approvals.json.protection/state.json');
    await rm(staged, { recursive: true });
    await expect(answerEmergencyFrame(frame, context)).rejects.toMatchObject({
      name: 'SafeApprovalStateDamagedError',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('invalidates an in-flight use across a stop while preserving unrelated uses', () => {
  const fences = createEmergencyUseFences();
  const before = fences.capture();
  fences.capture().stopped(new Set(['owner']));
  expect(() => before.assertUninterrupted(['consumer', 'owner'])).toThrow('project-stopped');
  expect(() => before.assertUninterrupted(['unrelated'])).not.toThrow();
  expect(() => fences.capture().assertUninterrupted(['consumer', 'owner'])).not.toThrow();
});
