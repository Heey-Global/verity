import { createHash } from 'node:crypto';
import { verifySecretAuditChain } from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';
import { createSecretAccess } from './secret-access.js';
import { createInMemorySecretAuditLog, secretAuditSha256Hex } from './secret-audit-log.js';

function setup() {
  const audit = createInMemorySecretAuditLog();
  const access = createSecretAccess(
    async () => {
      throw new Error('not resolved in this test');
    },
    async () => 'user-1',
    audit,
  );
  return { audit, access };
}

describe('secret access audit', () => {
  it('appends a verifiable secret_used event with names and a hashed actor', async () => {
    const { audit, access } = setup();
    await access.recordUse?.({
      projectId: 'project-1',
      person: { userId: 'user-1' },
      references: ['EXPO_TOKEN', 'EXPO_TOKEN', 'release/prod/ASC_KEY_P8'],
      delivery: 'dev-server',
    });
    const events = await audit.query({ projectId: 'project-1' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'secret_used',
      actorHash: createHash('sha256').update('user-1').digest('hex'),
      usage: { references: ['EXPO_TOKEN', 'release/prod/ASC_KEY_P8'], delivery: 'dev-server' },
    });
    expect(verifySecretAuditChain(events, secretAuditSha256Hex).ok).toBe(true);
  });

  it('records nothing for a call without secret references', async () => {
    // The audit schema requires at least one reference; recording an empty use would
    // throw after the approval was consumed and fail a request that needed no secret.
    const { audit, access } = setup();
    await access.recordUse?.({
      projectId: 'project-1',
      person: { userId: 'user-1' },
      references: [],
      delivery: 'cli',
    });
    expect(await audit.query({ projectId: 'project-1' })).toEqual([]);
  });

  it('accepts bracketed IPv6 and underscore hosts in the audit record', async () => {
    const { audit, access } = setup();
    for (const targetHost of ['[::1]', 'svc_internal.example.com']) {
      await access.recordUse?.({
        projectId: 'project-1',
        person: { userId: 'user-1' },
        references: ['API_TOKEN'],
        delivery: 'http',
        targetHost,
      });
    }
    expect(await audit.query({ projectId: 'project-1' })).toHaveLength(2);
  });
});
