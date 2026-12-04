import {
  createNodeRestrictedHttpJsonTransport as createVaultTransport,
  type RestrictedHttpJsonTransport,
} from '@verity/vault';

import {
  assertProjectTransportAuthority,
  projectTransportSignal,
} from './project-transport-authority.js';

// The connector, its redaction and its address policy live in the Safe service
// (ADR 0034). The Server keeps this module for the paths that still run here — the
// legacy GET adapter and the streaming CLI broker — and for its own imports.
export {
  createRestrictedHttpJsonConnector,
  isForbiddenAddress,
  redactAllSecretForms,
  redactionOrder,
  RestrictedHttpJsonRejectedError,
  restrictedHttpJsonProfileSchema,
  restrictedHttpJsonRequestSchema,
  type RestrictedHttpJsonProfile,
  type RestrictedHttpJsonRequest,
  type RestrictedHttpJsonResult,
  type RestrictedHttpJsonTransport,
} from '@verity/vault';

/**
 * The Safe's HTTPS transport, bound to the calling project's transport authority: a
 * retired session aborts the request, and the authority is rechecked after the DNS
 * answer passed and before the connection opens.
 */
export function createNodeRestrictedHttpJsonTransport(
  options?: Parameters<typeof createVaultTransport>[0],
): RestrictedHttpJsonTransport {
  const transport = createVaultTransport(options);
  return (request) =>
    transport({
      ...request,
      signal: projectTransportSignal(request.signal ?? AbortSignal.timeout(request.timeoutMs)),
      authorizeRequest: async () => {
        await request.authorizeRequest();
        await assertProjectTransportAuthority();
      },
    });
}
