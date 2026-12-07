import type { SecretDestinationOffer } from '@verity/mobile';
import { useMemo } from 'react';

import { createVerityClient } from '../lib/client';
import { useProjectAccess } from '../lib/useProjectAccess';
import { Row, ToggleRow } from './ui';

/**
 * Whether the signed-in person may remember a card's destination: Manage in the card's
 * project (ADR 0036). `undefined` until the project answered, and for a card that
 * offers none. A project that cannot be read leaves the choice on offer, as
 * `projectAccess` does; the Server checks Manage again, in each secret's own project,
 * when the card is allowed.
 */
export function useMayRememberDestination(offer: SecretDestinationOffer | null) {
  const offered = offer !== null;
  const client = useMemo(() => (offered ? createVerityClient() : null), [offered]);
  return useProjectAccess(client, offer?.projectId ?? '')?.manage;
}

/** "Remember this destination for the secret", or why this request is the only one. */
export function SecretDestinationRemember({
  offer,
  mayRemember,
  remember,
  onRememberChange,
  disabled,
}: {
  offer: SecretDestinationOffer;
  mayRemember: boolean;
  remember: boolean;
  onRememberChange: (value: boolean) => void;
  disabled: boolean;
}) {
  return mayRemember ? (
    <ToggleRow
      title="Remember this destination for the secret"
      subtitle={offer.host}
      value={remember}
      onValueChange={onRememberChange}
      disabled={disabled}
    />
  ) : (
    <Row
      leading={{ icon: 'info' }}
      title="Destination not remembered"
      subtitle="Only people with Manage access can remember this destination for the secret."
    />
  );
}
