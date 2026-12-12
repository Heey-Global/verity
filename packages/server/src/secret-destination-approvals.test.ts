import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectSecretSource } from './doppler-secret-reference.js';
import { createPostgresSecretAuditLog } from './secret-audit-log.js';
import {
  createSecretDestinationApprovals,
  rememberCardDestination,
} from './secret-destination-approvals.js';

let ctx: TestDb;
let store: EventStore;
beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db, createSecretCipher('ef'.repeat(32)));
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await store.upsertProject({
    id: 'p1',
    owner: 'acme',
    repo: 'p1',
    containerName: 'dev-acme-p1',
    state: 'active',
  });
  await ctx.db
    .insertInto('users')
    .values([
      { id: 'manager', role: 'member', status: 'active' },
      { id: 'member', role: 'member', status: 'active' },
    ])
    .execute();
  await ctx.db
    .insertInto('project_memberships')
    .values(
      (['manager', 'member'] as const).map((user) => ({
        project_id: 'p1',
        user_id: user,
        can_read: true,
        can_execute: true,
        can_code: true,
        can_manage: user === 'manager',
      })),
    )
    .execute();
  await store.safeSecrets.create({
    id: 'secret-1',
    projectId: 'p1',
    name: 'STRIPE_SECRET_KEY',
    usage: 'code',
    owner: { kind: 'project', projectId: 'p1' },
    createdBy: 'manager',
    ownerKey: { keyId: 'key-p1', wrapped: 'wrapped-p1' },
    sealed: { keyId: 'key-p1', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: `${'a'.repeat(24)}==` },
  });
});

const sources: ProjectSecretSource[] = [
  {
    storage: 'builtin',
    id: 'safe-secret:secret-1',
    secretId: 'secret-1',
    name: 'STRIPE_SECRET_KEY',
    version: 1,
    usable: true,
  },
];
const request = (url: string) => ({
  method: 'POST',
  url,
  secretAlias: 'STRIPE_SECRET_KEY',
  auth: { header: 'Authorization', scheme: 'Bearer' },
});
const approvals = () =>
  createSecretDestinationApprovals({
    store,
    getProjectBindings: async () => sources,
    audit: createPostgresSecretAuditLog(ctx.db),
  });

/** The card's event as the conductor stored it, with the Server's presentation. */
async function cardEvent(input: Record<string, unknown>) {
  await store.createSession({
    sessionId: 's1',
    worktree: '/tmp/s1',
    model: 'codex/default',
    projectId: 'p1',
  });
  await store.appendEvent('s1', {
    t: 'permission',
    id: 'tool-1',
    tool: 'verity_http_request',
    input,
    riskClass: 'ask',
  });
}

describe('protected secrets on the approval card (ADR 0038)', () => {
  it('describes each built-in secret with the Safe’s protection state', async () => {
    const protectionOf = vi.fn(async () => 'device' as const);
    const card = await createSecretDestinationApprovals({
      store,
      getProjectBindings: async () => sources,
      protectionOf,
    }).presentation('p1', 'verity_http_request', request('https://api.stripe.com/v1/charges'));
    expect(card.secretApproval).toEqual({
      projectId: 'p1',
      secrets: [
        expect.objectContaining({
          alias: 'STRIPE_SECRET_KEY',
          secretId: 'secret-1',
          version: 1,
          ownerProjectId: 'p1',
          protection: 'device',
        }),
      ],
    });
    expect(protectionOf).toHaveBeenCalledWith('p1', 'secret-1');
  });

  // The card's input is the agent's input with these fields spread over it; a key left
  // out would let an agent's own `secretApproval` reach the app.
  it.each([
    ['verity_http_request', request('https://api.stripe.com/v1/charges')],
    ['verity_http_request', request('https://10.0.0.1/v1')],
    ['verity_secret_run', { command: ['/usr/bin/true'], secrets: [] }],
    ['verity_docker', { action: 'ps' }],
  ])('always sets the field on a %s card, even when it has nothing to say', async (tool, input) => {
    const failing = createSecretDestinationApprovals({
      store,
      getProjectBindings: async () => sources,
      protectionOf: async () => {
        throw new Error('Safe unreachable');
      },
    });
    for (const presented of [
      await approvals().presentation('p1', tool, input),
      await failing.presentation('p1', tool, input),
    ])
      expect(Object.hasOwn(presented, 'secretApproval')).toBe(true);
  });
});

describe('remembering a destination from the approval card (ADR 0036)', () => {
  it('offers the host only while the secret has no destination, and never for an IP', async () => {
    const offered = await approvals().presentation(
      'p1',
      'verity_http_request',
      request('https://API.stripe.com/v1/charges'),
    );
    expect(offered).toEqual({
      secretDestination: {
        projectId: 'p1',
        host: 'api.stripe.com',
        references: ['STRIPE_SECRET_KEY'],
      },
    });
    expect(
      await approvals().presentation('p1', 'verity_http_request', request('https://10.0.0.1/v1')),
    ).toEqual({});
    expect(await approvals().presentation('p1', 'verity_secret_run', {})).toEqual({});
    await store.secretDestinations.add({
      target: { kind: 'builtin', projectId: 'p1', secretId: 'secret-1' },
      destination: 'api.stripe.com',
      addedBy: 'manager',
      record: async () => {},
    });
    expect(
      await approvals().presentation(
        'p1',
        'verity_http_request',
        request('https://api.stripe.com/v1/charges'),
      ),
    ).toEqual({});
  });

  // The app warns from this field alone, so it has to name every plaintext secret.
  it('tells a command card how each secret reaches the program', async () => {
    const run = (plaintext?: true) => ({
      command: ['/usr/bin/stripe', 'charges'],
      secrets: [
        { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY', ...(plaintext && { plaintext }) },
      ],
    });
    expect(await approvals().presentation('p1', 'verity_secret_run', run())).toEqual({
      secretDelivery: [
        { reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext', reason: 'no_destinations' },
      ],
    });
    await store.secretDestinations.add({
      target: { kind: 'builtin', projectId: 'p1', secretId: 'secret-1' },
      destination: 'api.stripe.com',
      addedBy: 'manager',
      record: async () => {},
    });
    expect(await approvals().presentation('p1', 'verity_secret_run', run())).toEqual({
      secretDelivery: [
        {
          reference: 'STRIPE_SECRET_KEY',
          delivery: 'placeholder',
          destinations: ['api.stripe.com'],
        },
      ],
    });
    expect(await approvals().presentation('p1', 'verity_secret_run', run(true))).toEqual({
      secretDelivery: [
        { reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext', reason: 'requested' },
      ],
    });
  });

  it('stores the host the Server presented, for a manager, and records it', async () => {
    const presentation = await approvals().presentation(
      'p1',
      'verity_http_request',
      request('https://api.stripe.com/v1/charges'),
    );
    // The app's request carries only the flag; the host comes from the card's own event.
    await cardEvent({ ...request('https://api.stripe.com/v1/charges'), ...presentation });
    const remember = (userId: string, phase: 'check' | 'save', pending = true) =>
      rememberCardDestination(
        { approvals: approvals(), store, isPending: () => pending },
        userId,
        's1',
        'tool-1',
        phase,
      );
    expect(await remember('member', 'check')).toBe('manage_required');
    expect(await remember('manager', 'check', false)).toBe('unavailable');
    // The check changes and records nothing.
    expect(await remember('manager', 'check')).toBe('ok');
    expect(await store.secretDestinations.ofBuiltin(['secret-1'])).toEqual(new Map());
    expect(await createPostgresSecretAuditLog(ctx.db).query({ projectId: 'p1' })).toEqual([]);
    expect(await remember('manager', 'save', false)).toBe('ok');
    expect(await store.secretDestinations.ofBuiltin(['secret-1'])).toEqual(
      new Map([['secret-1', ['api.stripe.com']]]),
    );
    const events = await createPostgresSecretAuditLog(ctx.db).query({ projectId: 'p1' });
    expect(events.map((event) => event.change)).toEqual([
      {
        action: 'destination_added',
        reference: 'STRIPE_SECRET_KEY',
        secretId: 'secret-1',
        destination: 'api.stripe.com',
      },
    ]);
  });

  it('never remembers an offer that does not match the request the card stands for', async () => {
    // Defence in depth: even a stored offer naming another host than the request's URL
    // is refused, so nothing but the Server's own derivation is ever remembered.
    await cardEvent({
      ...request('https://api.stripe.com/v1/charges'),
      secretDestination: {
        projectId: 'p1',
        host: 'evil.example.com',
        references: ['STRIPE_SECRET_KEY'],
      },
    });
    expect(
      await rememberCardDestination(
        { approvals: approvals(), store, isPending: () => true },
        'manager',
        's1',
        'tool-1',
        'check',
      ),
    ).toBe('unavailable');
    expect(await store.secretDestinations.ofBuiltin(['secret-1'])).toEqual(new Map());
  });

  it('offers nothing to remember when the card has no destination of its own', async () => {
    await cardEvent(request('https://api.stripe.com/v1/charges'));
    expect(
      await rememberCardDestination(
        { approvals: approvals(), store, isPending: () => true },
        'manager',
        's1',
        'tool-1',
        'check',
      ),
    ).toBe('unavailable');
  });
});
