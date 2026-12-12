import { createHash } from 'node:crypto';
import { deviceApprovalRequestPreimage } from '@verity/secret-contracts';
import { expect, it } from 'vitest';

import { managedDevServerApprovalRequest } from './managed-dev-server-device-approval.js';
import { cardRequest } from './signed-secret-approvals.js';

/**
 * Test vectors shared with `packages/mobile/src/secret-use-approval.test.ts`: the app signs
 * these digests from the requests its cards show, and the Server and the Safe compute them
 * from the requests they execute (ADR 0038). If either side changes how a request is
 * encoded, ordered or defaulted, both tests break here instead of every signed use failing
 * in the Safe.
 */
const VECTORS = {
  http: '8e79eb8b781cdf2685d4db602b853fdb6cb495d47c039a5fd8e54eb9741086be',
  cli: '0b46a6176ddc26f7fa1b9e9d0fefec9db3783e26b7f5da25a5d1dd995818a519',
  devServer: '86aec3c02822cae1133727441eb2b3b41cec3d973af2eac0a3693ea55178db64',
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
// What a card carries besides the request; the Server strips it before hashing.
const presentation = { secretApproval: { projectId: 'shop', secrets: [] }, secretDelivery: [] };

it('hashes an HTTP card the way the app signs it', () => {
  const input = {
    url: 'https://api.stripe.com/v1/customers',
    secretAlias: 'STRIPE_SECRET_KEY',
    auth: { header: 'Authorization', scheme: 'Bearer' },
    ...presentation,
  };
  expect(sha256(deviceApprovalRequestPreimage('http', cardRequest(input) as never))).toBe(
    VECTORS.http,
  );
});

it('hashes a command card the way the app signs it', () => {
  const input = {
    command: ['/usr/local/bin/stripe', 'customers', 'list'],
    secrets: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_API_KEY' }],
    ...presentation,
  };
  expect(sha256(deviceApprovalRequestPreimage('cli', cardRequest(input) as never))).toBe(
    VECTORS.cli,
  );
});

it('hashes a dev server start the way the app signs it', () => {
  const request = managedDevServerApprovalRequest(
    { serverId: 'shop-preview', command: 'npm run dev -- --port {port}', workdir: 'apps/shop' },
    [
      { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY' },
      { secretAlias: 'ATTENDEE_API_KEY', env: 'ATTENDEE_KEY' },
    ],
    [
      {
        reference: 'STRIPE_SECRET_KEY',
        delivery: 'placeholder',
        destinations: ['z.stripe.com', 'api.stripe.com'],
      },
      { reference: 'ATTENDEE_API_KEY', delivery: 'plaintext', reason: 'no_destinations' },
    ],
  );
  expect(sha256(deviceApprovalRequestPreimage('dev-server', request!))).toBe(VECTORS.devServer);
});
