import { dopplerDestinationKey } from '@verity/store';
import { describe, expect, it } from 'vitest';

import type { ProjectSecretSource } from './doppler-secret-reference.js';
import {
  SecretDestinationRefusedError,
  createSecretDestinationPolicy,
} from './secret-destination-policy.js';

const sources: ProjectSecretSource[] = [
  {
    id: 'binding-1',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'portal',
    dopplerConfig: 'prd',
  },
  {
    storage: 'builtin',
    id: 'safe-secret:secret-1',
    secretId: 'secret-1',
    name: 'STRIPE_SECRET_KEY',
    version: 1,
    usable: true,
  },
];

function policy(builtin: Record<string, string[]>, doppler: Record<string, string[]>) {
  return createSecretDestinationPolicy({
    secretDestinations: {
      ofBuiltin: async (ids: readonly string[]) =>
        new Map(ids.flatMap((id) => (builtin[id] ? [[id, builtin[id]] as const] : []))),
      ofDoppler: async () => new Map(Object.entries(doppler)),
    } as never,
  });
}

describe('secret destination policy (ADR 0036)', () => {
  it('lets a secret reach only hosts its destinations cover', async () => {
    const check = policy({ 'secret-1': ['api.stripe.com'] }, {});
    await expect(
      check.assertHost(sources, ['STRIPE_SECRET_KEY'], 'api.stripe.com'),
    ).resolves.toBeDefined();
    const refused = check.assertHost(sources, ['STRIPE_SECRET_KEY'], 'evil.example.com');
    await expect(refused).rejects.toBeInstanceOf(SecretDestinationRefusedError);
    // The agent learns where the secret may go and who can change it, never a value.
    await expect(refused).rejects.toThrow(/STRIPE_SECRET_KEY may only be sent to api\.stripe\.com/);
  });

  it('leaves a secret without destinations to the approval card', async () => {
    const check = policy({}, {});
    const destinations = await check.assertHost(sources, ['STRIPE_SECRET_KEY'], 'any.example.com');
    expect(destinations.get('STRIPE_SECRET_KEY')).toEqual([]);
  });

  it('checks Doppler secrets by binding and name, and every reference of a request', async () => {
    const check = policy(
      {},
      { [dopplerDestinationKey('binding-1', 'MAILCHIMP_API_KEY')]: ['*.api.mailchimp.com'] },
    );
    await expect(
      check.assertHost(sources, ['MAILCHIMP_API_KEY'], 'us6.api.mailchimp.com'),
    ).resolves.toBeDefined();
    // One secret without destinations does not let another one with them go elsewhere.
    await expect(
      check.assertHost(sources, ['OTHER_TOKEN', 'MAILCHIMP_API_KEY'], 'evil.example.com'),
    ).rejects.toThrow(/MAILCHIMP_API_KEY/);
  });
});
