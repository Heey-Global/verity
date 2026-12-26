import { EventEmitter } from 'node:events';
import type { EventStore } from '@verity/store';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { parseBackupGrant } from './uplink-backup-token.js';
import { UplinkControlClient, UPLINK_CONTROL_URL } from './uplink-control-client.js';

const repositoryId = 'ab'.repeat(16);
const now = Date.parse('2026-12-26T12:00:00Z');
const issued = {
  type: 'backup.issued',
  repositoryId,
  origin: 'https://backup.example',
  token: 'fixture',
  expiresAt: '2026-12-26T12:30:00Z',
};

it('accepts a grant for the asked repository only, over HTTPS and for a bounded time', () => {
  expect(parseBackupGrant(issued, repositoryId, now)).toEqual({
    origin: 'https://backup.example',
    token: 'fixture',
    expiresAt: now + 30 * 60_000,
  });
  for (const change of [
    { repositoryId: 'cd'.repeat(16) },
    { origin: 'http://backup.example' },
    { origin: 'https://backup.example/path' },
    { origin: 'https://user@backup.example' },
    { token: 'line\nbreak' },
    { expiresAt: '2026-12-26T11:59:59Z' },
    { expiresAt: '2026-12-27T12:00:00Z' },
  ])
    expect(() => parseBackupGrant({ ...issued, ...change }, repositoryId, now)).toThrow(
      'invalid Uplink backup token',
    );
  expect(parseBackupGrant({ type: 'backup.error', code: 'quota_exceeded' }, repositoryId)).toBe(
    'quota_exceeded',
  );
  expect(parseBackupGrant({ type: 'backup.error', code: 'later' }, repositoryId)).toBe(
    'unavailable',
  );
});

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;
  sent: Record<string, unknown>[] = [];
  ping = vi.fn();
  close = vi.fn(() => {
    this.readyState = WebSocket.CLOSED;
    this.emit('close', 1000, Buffer.alloc(0));
  });
  terminate = this.close;
  send(value: string, callback?: () => void): void {
    this.sent.push(JSON.parse(value) as Record<string, unknown>);
    callback?.();
  }
}
const clients: UplinkControlClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.stop();
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Connects on demand and answers each hello with these features and capabilities. */
function service(
  features: string[],
  capabilities: string[],
  subscriptionKey: string | null = 'fixture',
  refusal?: string,
) {
  const sockets: FakeSocket[] = [];
  const disabled = vi.fn(() => Promise.resolve());
  const client = new UplinkControlClient({
    url: UPLINK_CONTROL_URL,
    store: {
      getVeritySettings: () =>
        Promise.resolve({
          uplinkSubscriptionKey: subscriptionKey,
          uplinkInstallationId: 'installation-1',
          premiumRemoteAccessEnabled: false,
        }),
      updateVeritySettings: () => Promise.resolve({}),
      listPendingUplinkShareRemovals: () => Promise.resolve([]),
    } as unknown as EventStore,
    serverVersion: 'test',
    onFeaturesDisabled: disabled,
    webSocketFactory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      setTimeout(() => {
        socket.readyState = WebSocket.OPEN;
        socket.emit('open');
        const welcome = {
          type: 'welcome',
          installationId: 'installation-1',
          features,
          capabilities,
          leaseUntil: new Date(Date.now() + 60_000).toISOString(),
        };
        socket.emit(
          'message',
          Buffer.from(JSON.stringify(refusal ? { type: 'reject', reason: refusal } : welcome)),
        );
      });
      return socket as unknown as WebSocket;
    },
  });
  clients.push(client);
  client.start();
  return { client, sockets, disabled };
}

it('connects for a token, asks for the repository and disconnects again', async () => {
  const { client, sockets } = service(['backup-storage'], ['backup-storage-v1']);
  await flush();
  // Nothing needs the connection, so the rights are unknown until someone asks.
  expect(client.backupGranted()).toBeUndefined();
  await client.checkEntitlements();
  expect(client.backupGranted()).toBe(true);
  await vi.waitFor(() => expect(client.diagnostics().control).toBe('idle'));
  const pending = client.backupToken(repositoryId);
  await vi.waitFor(() =>
    expect(sockets.at(-1)!.sent.map(({ type }) => type)).toContain('backup.token'),
  );
  const socket = sockets.at(-1)!;
  expect(socket.sent[0]).toMatchObject({
    type: 'hello',
    capabilities: ['webhook-v1', 'backup-storage-v1'],
  });
  const request = socket.sent.find(({ type }) => type === 'backup.token')!;
  expect(request).toEqual({
    type: 'backup.token',
    requestId: expect.any(String) as string,
    repositoryId,
  });
  socket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        ...issued,
        requestId: request['requestId'],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    ),
  );
  await expect(pending).resolves.toMatchObject({ origin: 'https://backup.example' });
  await vi.waitFor(() => expect(client.diagnostics().control).toBe('idle'));
});

it.each([
  ['the feature', [], ['backup-storage-v1']],
  ['the capability', ['backup-storage'], []],
])('sends no request without %s', async (_name, features, capabilities) => {
  const { client, sockets } = service(features, capabilities);
  await expect(client.backupToken(repositoryId)).resolves.toBe('not_entitled');
  expect(client.backupGranted()).toBe(false);
  for (const socket of sockets)
    expect(socket.sent.map(({ type }) => type)).not.toContain('backup.token');
});

// A torn-down connection would also revoke public links that have nothing to do with it.
it('ignores an answer nobody waits for any more', async () => {
  const { client, sockets, disabled } = service(['backup-storage'], ['backup-storage-v1']);
  const pending = client.backupToken(repositoryId);
  await vi.waitFor(() =>
    expect(sockets.at(-1)?.sent.map(({ type }) => type)).toContain('backup.token'),
  );
  const socket = sockets.at(-1)!;
  disabled.mockClear();
  for (const type of ['backup.issued', 'backup.error'])
    socket.emit('message', Buffer.from(JSON.stringify({ type, requestId: 'timed-out' })));
  await flush();
  expect(socket.close).not.toHaveBeenCalled();
  expect(disabled).not.toHaveBeenCalled();
  const { requestId } = socket.sent.find(({ type }) => type === 'backup.token')!;
  const refusal = { type: 'backup.error', requestId, code: 'unavailable' };
  socket.emit('message', Buffer.from(JSON.stringify(refusal)));
  await expect(pending).resolves.toBe('unavailable');
});

it('takes a missing subscription key for a definite answer', async () => {
  const { client } = service([], [], null);
  // The remote copies ask for this while the answer is unknown.
  await client.checkEntitlements().catch(() => undefined);
  expect(client.backupGranted()).toBe(false);
  await expect(client.backupToken(repositoryId)).resolves.toBe('not_entitled');
});

it('does not take an expired lease for a refusal', async () => {
  const { client } = service(['backup-storage'], ['backup-storage-v1']);
  await client.checkEntitlements();
  expect(client.backupGranted()).toBe(true);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  expect(client.backupGranted()).toBeUndefined();
  clock.mockRestore();
});

it('does not dial again with a key that Uplink turned down', async () => {
  const { client, sockets } = service([], [], 'fixture', 'revoked');
  await expect(client.backupToken(repositoryId)).resolves.toBe('not_entitled');
  await flush();
  const dialled = sockets.length;
  await expect(client.backupToken(repositoryId)).resolves.toBe('not_entitled');
  expect(sockets).toHaveLength(dialled);
});
