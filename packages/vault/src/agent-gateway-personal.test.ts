import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { AgentGatewayPersonalCredentials } from './agent-gateway-personal.js';
import { CodexCredentialSpill } from './codex-credential-spill.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const KEY = '7c'.repeat(32);
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const login = (token: string) =>
  JSON.stringify({
    tokens: { access_token: token, refresh_token: `${token}-r`, account_id: `acct-${token}` },
  });
const revision = (value: string) => createHash('sha256').update(value).digest('hex');
const section = (authJson: string | undefined) => ({
  instanceUserId: 'admin',
  unsealKey: KEY,
  people:
    authJson === undefined
      ? []
      : [
          {
            userId: 'lena',
            accounts: [
              {
                connectionId: ACCOUNT,
                codex: { sourceRevision: revision(authJson), authJson },
              },
            ],
          },
        ],
});

// The spill holds the rotating refresh token the Server has not acknowledged
// yet. A new sign-in of the same account writes the same file; clearing the old
// login must not delete it, or a restart before the acknowledgement loses the
// account's login.
it("keeps a re-signed-in account's spill and clears a removed one's", async () => {
  const root = await mkdtemp(join(tmpdir(), 'verity-personal-spill-'));
  roots.push(root);
  const pathFor = (key: string) => join(root, `spill-${key}`);
  const credentials = new AgentGatewayPersonalCredentials(pathFor);
  const spill = new CodexCredentialSpill(pathFor(ACCOUNT));

  await credentials.configure(section(login('first')));
  expect((await spill.read(KEY))?.authJson).toBe(login('first'));

  await credentials.configure(section(login('second')));
  expect((await spill.read(KEY))?.authJson).toBe(login('second'));
  expect(credentials.codex('lena', ACCOUNT).kind).toBe('own');

  await credentials.configure(section(undefined));
  expect(existsSync(pathFor(ACCOUNT))).toBe(false);
  expect(credentials.codex('lena', ACCOUNT).kind).toBe('none');
});
