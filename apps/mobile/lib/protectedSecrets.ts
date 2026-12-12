import {
  secretApprovalNeedsDevice,
  secretApprovalOf,
  type ManagedDevServer,
  type SecretApprovalCard,
} from '@verity/mobile';

/** A card's protected secrets, when the Server marked any (ADR 0038). */
export function protectedSecretCard(input: unknown): SecretApprovalCard | undefined {
  const card = secretApprovalOf(input);
  return card !== null && card !== 'unreadable' && secretApprovalNeedsDevice(card)
    ? card
    : undefined;
}

/** The Server sent a card this app cannot read; it may hide a protected secret, so
 *  nothing unsigned is offered for it (ADR 0038). */
export function unreadableSecretApproval(input: unknown): boolean {
  return secretApprovalOf(input) === 'unreadable';
}

/** The protected secrets of a managed dev server, when it has any. */
export function devServerProtectedCard(server: ManagedDevServer): SecretApprovalCard | undefined {
  return protectedSecretCard({ secretApproval: server.secretApproval });
}
