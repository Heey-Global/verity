import { findSecretPlaceholders, secretPlaceholderSchema } from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';

import {
  SecretPlaceholderRegistry,
  SecretPlaceholderRegistryFullError,
} from './secret-placeholder-registry.js';

const PEER = 'ab'.repeat(32);
const OTHER_PEER = 'cd'.repeat(32);

function setup(options: { maxEntries?: number } = {}) {
  let now = 1_000_000;
  const registry = new SecretPlaceholderRegistry({ now: () => now, ...options });
  const issue = (destinations = ['api.example.com', '*.uploads.example.com'], ttlSeconds = 60) =>
    registry.issue(
      { purpose: 'cli', projectId: 'project-1', peerFingerprint: PEER, destinations, ttlSeconds },
      Buffer.from('sk_live_value'),
    );
  return { registry, issue, advance: (ms: number) => (now += ms) };
}

describe('SecretPlaceholderRegistry', () => {
  it('issues a fresh, well-formed placeholder each time', () => {
    const { issue } = setup();
    const first = issue().placeholder;
    const second = issue().placeholder;
    expect(secretPlaceholderSchema.safeParse(first).success).toBe(true);
    // The gateway finds placeholders by this scan; one it cannot find is never exchanged.
    expect(findSecretPlaceholders(`Bearer ${first}`)).toEqual([first]);
    expect(first).not.toBe(second);
  });

  it('exchanges only for the bound peer and a covered host', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue();
    expect(registry.exchange(PEER, 'api.example.com', placeholder)?.toString()).toBe(
      'sk_live_value',
    );
    expect(registry.exchange(PEER, 'a.b.uploads.example.com', placeholder)).toBeDefined();
    expect(registry.exchange(PEER, 'API.Example.com.', placeholder)).toBeDefined();
    expect(registry.exchange(OTHER_PEER, 'api.example.com', placeholder)).toBeUndefined();
    expect(registry.exchange(PEER, 'evil.example.com', placeholder)).toBeUndefined();
    expect(registry.exchange(PEER, 'uploads.example.com', placeholder)).toBeUndefined();
    expect(registry.exchange('not-a-fingerprint', 'api.example.com', placeholder)).toBeUndefined();
  });

  it('accepts the peer fingerprint in its colon-separated uppercase form', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue();
    const colons = PEER.toUpperCase().match(/../g)!.join(':');
    expect(registry.exchange(colons, 'api.example.com', placeholder)).toBeDefined();
    expect(registry.coversHost(colons, 'api.example.com')).toBe(true);
  });

  it('admits CONNECT only to hosts a live placeholder of the peer covers', () => {
    const { registry, issue, advance } = setup();
    issue(['api.example.com'], 60);
    expect(registry.coversHost(PEER, 'api.example.com')).toBe(true);
    expect(registry.coversHost(PEER, 'other.example.com')).toBe(false);
    expect(registry.coversHost(OTHER_PEER, 'api.example.com')).toBe(false);
    advance(60_000);
    expect(registry.coversHost(PEER, 'api.example.com')).toBe(false);
  });

  it('invalidates issuance in the stopped owner or consuming project only', () => {
    const { registry } = setup();
    const policy = {
      protectionRevision: registry.protectionRevision,
      stopRevision: registry.stopRevision,
    };
    const request = {
      purpose: 'dev-server' as const,
      projectId: 'target',
      peerFingerprint: PEER,
      destinations: ['api.example.com'],
      ttlSeconds: 60,
    };
    registry.revokeProjects(new Set(['owner']));
    expect(() => registry.issue(request, Buffer.from('doppler'), policy)).not.toThrow();
    expect(() =>
      registry.issue(request, Buffer.from('builtin'), {
        ...policy,
        secret: { projectId: 'owner', id: 'secret' },
      }),
    ).toThrow('A project stopped');
    registry.revokeProjects(new Set(['target']));
    expect(() => registry.issue(request, Buffer.from('doppler'), policy)).toThrow(
      'A project stopped',
    );
  });

  it('expires a placeholder at its TTL and wipes its value', () => {
    const { registry, issue, advance } = setup();
    const { placeholder } = issue(undefined, 60);
    const value = registry.exchange(PEER, 'api.example.com', placeholder)!;
    advance(59_999);
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeDefined();
    advance(1);
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
    expect(value.every((byte) => byte === 0)).toBe(true);
    expect(registry.size).toBe(0);
  });

  it('keeps its own copy of the value, so the caller may wipe its buffer', () => {
    const registry = new SecretPlaceholderRegistry();
    const value = Buffer.from('secret-value');
    const { placeholder } = registry.issue(
      {
        purpose: 'dev-server',
        projectId: 'project-1',
        peerFingerprint: PEER,
        destinations: ['api.example.com'],
        ttlSeconds: 60,
      },
      value,
    );
    value.fill(0);
    expect(registry.exchange(PEER, 'api.example.com', placeholder)?.toString()).toBe(
      'secret-value',
    );
  });

  it('revokes at once and wipes the value; revoking again is harmless', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue();
    const value = registry.exchange(PEER, 'api.example.com', placeholder)!;
    registry.revoke(placeholder);
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
    expect(value.every((byte) => byte === 0)).toBe(true);
    expect(() => registry.revoke(placeholder)).not.toThrow();
  });

  it('extends a renewed placeholder', () => {
    const { registry, issue, advance } = setup();
    const { placeholder } = issue(['api.example.com'], 60);
    advance(50_000);
    const renewed = registry.renew({
      placeholder,
      destinations: ['api.example.com'],
      ttlSeconds: 60,
    });
    expect(renewed?.expiresAt).toBe(new Date(1_000_000 + 110_000).toISOString());
    advance(50_000);
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeDefined();
  });

  // A removed destination must stop working at the next renewal, and a renewal that
  // names a new host must not let an old placeholder reach it.
  it('narrows a renewal to the destinations it was issued for and never widens it', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue(['api.example.com', 'files.example.com']);
    registry.renew({
      placeholder,
      destinations: ['files.example.com', 'evil.example.net'],
      ttlSeconds: 60,
    });
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
    expect(registry.exchange(PEER, 'evil.example.net', placeholder)).toBeUndefined();
    expect(registry.exchange(PEER, 'files.example.com', placeholder)).toBeDefined();
  });

  it('revokes a placeholder none of whose destinations remain', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue(['api.example.com']);
    expect(
      registry.renew({ placeholder, destinations: ['other.example.com'], ttlSeconds: 60 }),
    ).toBeUndefined();
    expect(registry.size).toBe(0);
  });

  it('does not revive an expired placeholder', () => {
    const { registry, issue, advance } = setup();
    const { placeholder } = issue(['api.example.com'], 1);
    advance(1_000);
    expect(
      registry.renew({ placeholder, destinations: ['api.example.com'], ttlSeconds: 60 }),
    ).toBeUndefined();
  });

  it('refuses to issue beyond its limit instead of evicting a live placeholder', () => {
    const { registry, issue } = setup({ maxEntries: 2 });
    const kept = issue().placeholder;
    issue();
    expect(() => issue()).toThrow(SecretPlaceholderRegistryFullError);
    expect(registry.exchange(PEER, 'api.example.com', kept)).toBeDefined();
  });

  it('lists the live values of one peer for response redaction', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue();
    expect(registry.valuesFor(PEER).map((entry) => entry.placeholder)).toEqual([placeholder]);
    expect(registry.valuesFor(OTHER_PEER)).toEqual([]);
  });

  // A rotated sandbox certificate or a removed project must not keep exchanging values
  // until the placeholder expires.
  it('revokes placeholders whose peer no longer belongs to their project', () => {
    const { registry, issue } = setup();
    const { placeholder } = issue();
    registry.retainPeers((fingerprint) => (fingerprint === PEER ? 'project-1' : undefined));
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeDefined();
    registry.retainPeers((fingerprint) => (fingerprint === PEER ? 'project-2' : undefined));
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
  });
});
