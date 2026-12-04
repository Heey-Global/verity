import type { SignInState } from '@verity/mobile';
import type { ReactElement } from 'react';

import { StatusTag } from '../ui';

/**
 * An AI account's sign-in at a glance (ADR 0023 §3a): "Expired" once the
 * provider refused it, so it is signed in again before a turn is refused;
 * otherwise `connected`, by default "Connected".
 *
 * Returns the tag itself rather than wrapping it: a row reads its trailing
 * tag's label aloud, and a wrapper would keep "Expired" from VoiceOver.
 */
export function accountSignInTag(signIn: SignInState, connected?: ReactElement): ReactElement {
  if (signIn === 'expired') return <StatusTag intent="needsSetup" label="Expired" />;
  return connected ?? <StatusTag intent="ready" label="Connected" />;
}
