import { LEGACY_DOPPLER_CONNECTION_ID } from '@verity/store';
import { describe, expect, it } from 'vitest';

import {
  assertApprovedPlaintext,
  brokeredDopplerSnapshot,
  legacyDopplerApprovalSnapshot,
  reusableSecretConsent,
} from './brokered-doppler-binding.js';

const legacy = {
  bindingId: 'binding-1',
  connectionId: LEGACY_DOPPLER_CONNECTION_ID,
  dopplerProject: 'acme',
  dopplerConfig: 'prod',
};

describe('plaintext in an approval snapshot (ADR 0036)', () => {
  it('keeps the earlier form for a call without plaintext', () => {
    expect(JSON.stringify(brokeredDopplerSnapshot([legacy]))).toBe(
      JSON.stringify({ bindings: [legacy] }),
    );
    expect(brokeredDopplerSnapshot([legacy], ['B', 'A', 'B']).plaintext).toEqual(['A', 'B']);
  });

  // The legacy form names only project and config: matching it would let an approval
  // given before plaintext approvals cover a value nobody was warned about.
  it('offers no legacy approval form for a call with plaintext', () => {
    expect(legacyDopplerApprovalSnapshot(JSON.stringify(brokeredDopplerSnapshot([legacy])))).toBe(
      JSON.stringify({ dopplerProject: 'acme', dopplerConfig: 'prod' }),
    );
    expect(
      legacyDopplerApprovalSnapshot(JSON.stringify(brokeredDopplerSnapshot([legacy], ['KEY']))),
    ).toBeUndefined();
  });

  it('lets only secret tools without plaintext use or create reusable grants', () => {
    const plain = JSON.stringify(brokeredDopplerSnapshot([legacy]));
    const plaintext = JSON.stringify(brokeredDopplerSnapshot([legacy], ['KEY']));
    expect(reusableSecretConsent('verity_secret_run', plain)).toBe(true);
    expect(reusableSecretConsent('verity_http_request', plain)).toBe(true);
    expect(reusableSecretConsent('verity_secret_run', plaintext)).toBe(false);
    expect(reusableSecretConsent('verity_gmail', plain)).toBe(false);
  });

  it('accepts less plaintext than approved, never more, and other sources never', () => {
    const approved = brokeredDopplerSnapshot([legacy], ['KEY']);
    expect(() =>
      assertApprovedPlaintext(brokeredDopplerSnapshot([legacy]), approved),
    ).not.toThrow();
    expect(() =>
      assertApprovedPlaintext(brokeredDopplerSnapshot([legacy], ['KEY', 'OTHER']), approved),
    ).toThrow(/approval did not allow that/u);
    expect(() =>
      assertApprovedPlaintext(
        brokeredDopplerSnapshot([{ ...legacy, dopplerConfig: 'dev' }], ['KEY']),
        approved,
      ),
    ).toThrow(/changed after approval/u);
  });
});
