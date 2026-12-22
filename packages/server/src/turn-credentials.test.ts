import { deriveOpenCodeTurnBadge, openCodeTurnBadgeDigest } from '@verity/vault';
import { createConnection } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  createTurnCredentials,
  listenForOpenCodeTurnGrants,
  TURN_CAPABILITY_PATTERN,
  turnFitsSandbox,
} from './turn-credentials.js';

const binding = { projectId: 'p1', sessionId: 's1', turnId: 't1', userId: 'lena' };

describe('turn credentials', () => {
  it('names the turn and its person, only inside its own project', () => {
    const turns = createTurnCredentials();
    const token = turns.issue(binding);
    // The shape the sandbox helpers and the broker accept; anything else is dropped there.
    expect(token).toMatch(TURN_CAPABILITY_PATTERN);
    expect(turns.resolve({ projectId: 'p1', token })).toEqual(binding);
    expect(turns.resolve({ projectId: 'p2', token })).toBeUndefined();
    // A different last character, whatever the random one was.
    const altered = `${token.slice(0, 42)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(turns.resolve({ projectId: 'p1', token: altered })).toBeUndefined();
  });

  it('keeps a turn without an initiator personless', () => {
    const turns = createTurnCredentials();
    const token = turns.issue({ ...binding, userId: null });
    expect(turns.resolve({ projectId: 'p1', token })?.userId).toBeNull();
  });

  it('stops working when the turn settles, expires or its project is revoked', () => {
    let now = 0;
    const turns = createTurnCredentials({ now: () => now, ttlMs: 1_000 });
    const released = turns.issue(binding);
    turns.release(released);
    expect(turns.resolve({ projectId: 'p1', token: released })).toBeUndefined();

    const expiring = turns.issue(binding);
    now = 1_000;
    expect(turns.resolve({ projectId: 'p1', token: expiring })).toBeUndefined();

    const revoked = turns.issue(binding);
    const other = turns.issue({ ...binding, projectId: 'p2' });
    turns.revokeProject('p1');
    expect(turns.resolve({ projectId: 'p1', token: revoked })).toBeUndefined();
    expect(turns.resolve({ projectId: 'p2', token: other })?.projectId).toBe('p2');
  });

  // A removed member's running turn would otherwise keep signing and pushing as
  // them for up to a day; everyone else's turns in the project keep working.
  it("drops only the removed person's badges in that project", () => {
    const turns = createTurnCredentials();
    const removed = turns.issue(binding);
    const colleague = turns.issue({ ...binding, turnId: 't2', userId: 'maria' });
    const elsewhere = turns.issue({ ...binding, projectId: 'p2' });
    turns.revokeUser('p1', 'lena');
    expect(turns.resolve({ projectId: 'p1', token: removed })).toBeUndefined();
    expect(turns.resolve({ projectId: 'p1', token: colleague })?.userId).toBe('maria');
    expect(turns.resolve({ projectId: 'p2', token: elsewhere })?.userId).toBe('lena');
  });

  it('refuses to grow without bound', () => {
    const turns = createTurnCredentials({ capacity: 2 });
    turns.issue(binding);
    turns.issue(binding);
    expect(() => turns.issue(binding)).toThrow(/capacity/u);
  });
});

describe('turnFitsSandbox', () => {
  // A badge read out of one sandbox must prove nothing in another: a person's
  // badge only in their own sandbox, a badge without a person only in the
  // project's original sandbox, where such turns run.
  it('accepts a badge only in the sandbox it belongs to', () => {
    const own = { userId: 'lena', projectDefault: false };
    const other = { userId: 'bob', projectDefault: false };
    const original = { userId: 'admin', projectDefault: true };
    expect(turnFitsSandbox({ userId: 'lena' }, own)).toBe(true);
    expect(turnFitsSandbox({ userId: 'lena' }, other)).toBe(false);
    expect(turnFitsSandbox({ userId: 'lena' }, original)).toBe(false);
    expect(turnFitsSandbox({ userId: null }, original)).toBe(true);
    expect(turnFitsSandbox({ userId: null }, own)).toBe(false);
  });
});

describe('turn credentials across a Server restart', () => {
  // Supervised turns survive a restart; their badges must too, or every
  // recovered turn loses signing and pushing for the rest of its run.
  it('resolves a live badge after a restart, and never stores the badge itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-turn-badges-'));
    const persistPath = join(dir, 'badges.json');
    try {
      const before = createTurnCredentials({ persistPath });
      const binding = { projectId: 'p1', sessionId: 's1', turnId: 't1', userId: 'lena' };
      const token = before.issue(binding);
      const released = before.issue({ ...binding, turnId: 't2' });
      before.release(released);
      expect(readFileSync(persistPath, 'utf8')).not.toContain(token);

      const after = createTurnCredentials({ persistPath });
      expect(after.resolve({ projectId: 'p1', token })).toEqual(binding);
      expect(after.resolve({ projectId: 'p1', token: released })).toBeUndefined();
      // Expired badges do not come back either.
      const later = createTurnCredentials({ persistPath, now: () => Date.now() + 26 * 3_600_000 });
      expect(later.resolve({ projectId: 'p1', token })).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('checks the live OpenCode turn identity and revokes it on release', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'oc-turn-'));
  const path = join(temp, 'grants.sock');
  const turns = createTurnCredentials({ namedOpenCodeEnabled: true, now: () => 10 });
  const close = await listenForOpenCodeTurnGrants(path, turns);
  const connectionId = '00000000-0000-4000-8000-000000000001';
  try {
    expect(() =>
      turns.issue({ ...binding, userId: null, openCodeConnectionId: connectionId }),
    ).toThrow('personal turn');
    const token = turns.issue({ ...binding, openCodeConnectionId: connectionId });
    const check = (projectId: string, userId: string, accountId: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = createConnection(path, () => {
          socket.write(
            JSON.stringify({
              digest: openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(token)),
              projectId,
              userId,
              connectionId: accountId,
            }) + '\n',
          );
        });
        socket.setEncoding('utf8');
        socket.once('data', resolve);
        socket.once('error', reject);
      });
    const authorized = () => check(binding.projectId, binding.userId, connectionId);
    expect(await authorized()).toBe('1');
    expect(await check('other', binding.userId, connectionId)).toBe('0');
    expect(await check(binding.projectId, 'other', connectionId)).toBe('0');
    expect(await check(binding.projectId, binding.userId, 'other')).toBe('0');
    turns.release(token);
    expect(await authorized()).toBe('0');
  } finally {
    await close();
    rmSync(temp, { recursive: true, force: true });
  }
});

it('binds Control grants to their live provider, account and runner peer', async () => {
  const turns = createTurnCredentials({ namedOpenCodeEnabled: true });
  const control = { ...binding, projectId: 'verity-control' };
  const connectionId = '00000000-0000-4000-8000-000000000001';
  const userToken = turns.issue({
    ...control,
    controlProvider: { provider: 'claude', connectionId },
  });
  const ownerToken = turns.issue({
    ...control,
    userId: null,
    providerOnly: true,
    controlProvider: { provider: 'codex', connectionId: 'instance' },
  });
  const grant = {
    digest: openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(userToken)),
    projectId: control.projectId,
    provider: 'claude',
    connectionId,
  } as const;
  const ownerGrant = {
    digest: openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(ownerToken)),
    projectId: control.projectId,
    provider: 'codex',
    connectionId: 'instance',
  } as const;
  expect(await turns.controlProviderUser(grant)).toBe(control.userId);
  expect(await turns.controlProviderUser({ ...grant, provider: 'codex' })).toBeUndefined();
  expect(await turns.controlProviderUser({ ...grant, connectionId: 'instance' })).toBeUndefined();
  expect(await turns.controlProviderUser({ ...grant, projectId: 'project' })).toBeUndefined();
  expect(await turns.controlProviderUser(ownerGrant)).toBeNull();
  expect(turns.resolve({ projectId: control.projectId, token: ownerToken })).toBeUndefined();
  turns.revokeUser(control.projectId, control.userId);
  expect(await turns.controlProviderUser(grant)).toBeUndefined();
  expect(await turns.controlProviderUser(ownerGrant)).toBeNull();
  turns.release(ownerToken);
  expect(await turns.controlProviderUser(ownerGrant)).toBeUndefined();
});

it('does not reauthorize a previous process’s OpenCode turn on restart', () => {
  const temp = mkdtempSync(join(tmpdir(), 'open-code-turn-restart-'));
  try {
    const persistPath = join(temp, 'badges.json');
    const options = { namedOpenCodeEnabled: true, persistPath };
    const previous = createTurnCredentials(options);
    const connectionId = '00000000-0000-4000-8000-000000000001';
    const token = previous.issue({ ...binding, openCodeConnectionId: connectionId });
    const grant = {
      digest: openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(token)),
      projectId: binding.projectId,
      userId: binding.userId,
      connectionId,
    };
    expect(previous.permitsOpenCode(grant)).toBe(true);
    expect(previous.permitsOpenCode({ ...grant, digest: openCodeTurnBadgeDigest(token) })).toBe(
      false,
    );
    expect(
      previous.resolve({ projectId: binding.projectId, token: deriveOpenCodeTurnBadge(token) }),
    ).toBeUndefined();
    expect(readFileSync(persistPath, 'utf8')).not.toContain(connectionId);
    const restarted = createTurnCredentials(options);
    expect(restarted.resolve({ projectId: binding.projectId, token })).toEqual(binding);
    expect(restarted.permitsOpenCode(grant)).toBe(false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it('restores a Control grant only while its supervised session turn is live', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'ctl-grant-'));
  try {
    const persistPath = join(temp, 'badges.json');
    let live = true;
    const options = {
      namedOpenCodeEnabled: true,
      persistPath,
      restoredControlTurnIsLive: async (turnId: string, sessionId: string) =>
        live && turnId === binding.turnId && sessionId === binding.sessionId,
    };
    const previous = createTurnCredentials(options);
    const control = { ...binding, projectId: 'verity-control' };
    const provider = { provider: 'codex', connectionId: 'instance' } as const;
    const token = previous.issue({ ...control, controlProvider: provider });
    const ephemeral = previous.issue({ ...control, controlProvider: provider, providerOnly: true });
    const grant = {
      projectId: control.projectId,
      ...provider,
      digest: openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(token)),
    };
    const restarted = createTurnCredentials(options);
    expect(await restarted.controlProviderUser(grant)).toBeNull();
    expect(
      await restarted.controlProviderUser({
        ...grant,
        digest: openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(ephemeral)),
      }),
    ).toBeUndefined();
    live = false;
    expect(await restarted.controlProviderUser(grant)).toBeUndefined();
    live = true;
    restarted.release(token);
    expect(await restarted.controlProviderUser(grant)).toBeUndefined();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
