import { expect, it } from 'vitest';
import { protectionRequired } from './project-egress-probe-main.js';

it('treats an unreadable switch as on, so a protected server never passes unverified', async () => {
  expect(await protectionRequired(undefined)).toBe(true);
  expect(await protectionRequired('postgres://verity@127.0.0.1:1/verity')).toBe(true);
});
