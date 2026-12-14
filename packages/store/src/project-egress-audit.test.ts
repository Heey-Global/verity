import { expect, it } from 'vitest';
import { projectEgressHostAuditChanges } from './project-egress-audit.js';

it('drops malformed host audit entries instead of passing them to the strict audit log', () => {
  // The audit writer runs inside every policy write. One entry the strict payload schema
  // rejects would refuse all later writes of the project, session deletion included.
  const target = { host: 'example.com', protocol: 'tcp' as const, port: 443 };
  const entries = [
    { userId: null, recordedAt: 1, kind: 'requested', target },
    { userId: null, recordedAt: 2, kind: 'lookup_blocked', target: { ...target, extra: 1 } },
    { userId: null, recordedAt: 3, kind: 'expired', target, expiresAt: 3 },
    { userId: null, recordedAt: 'later', kind: 'requested', target },
    { userId: null, recordedAt: 4, kind: 'requested', target: { host: 'example.com' } },
    { userId: null, recordedAt: 5, kind: 'requested', target: null },
    { userId: 'manager', recordedAt: 6, kind: 'requested', target },
    { userId: null, recordedAt: 7, kind: 'allowed', target },
  ] as never;
  expect(projectEgressHostAuditChanges(entries)).toEqual([
    { userId: null, recordedAt: 1, kind: 'requested', target },
    { userId: null, recordedAt: 2, kind: 'lookup_blocked', target: { host: 'example.com' } },
    { userId: null, recordedAt: 3, kind: 'expired', target, expiresAt: 3 },
  ]);
});
