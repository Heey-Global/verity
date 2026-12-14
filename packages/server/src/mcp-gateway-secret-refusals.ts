import { DOPPLER_CONNECTION_REQUIRED_MESSAGE } from './doppler-credential.js';
import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import { SecretDestinationRefusedError } from './secret-destination-policy.js';

/**
 * What the loopback MCP gateway may tell an agent about a refused secret call. Only
 * texts built from validated references and slugs reach the agent; anything else is
 * reported as a generic failure.
 */

const DOPPLER_RESOLUTION_PHASES = new Set([
  'project configuration',
  'secret alias',
  'Doppler connection',
  'Doppler binding',
  'Doppler authentication',
  'Doppler request start',
  'Doppler request timeout',
  'Doppler response status',
  'Doppler response format',
  'Secret Safe connection',
]);
const SAFE_BINDING_MESSAGE = /^[A-Za-z0-9 _./`:,()-]{1,2000}$/u;
const SAFE_PROJECT_CONFIGURATION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}@v[1-9]\d{0,15}$/u;

export function dopplerResolutionMessage(error: DopplerSecretResolutionError): string | undefined {
  if (error.phase === undefined || !DOPPLER_RESOLUTION_PHASES.has(error.phase)) return undefined;
  // A fixed text naming no project or person: the agent relays it as the connect prompt.
  if (error.phase === 'Doppler connection') return DOPPLER_CONNECTION_REQUIRED_MESSAGE;
  // Built from validated references and Doppler slugs only (doppler-secret-reference.ts),
  // so the agent learns which binding is gone and which are connected.
  if (error.phase === 'Doppler binding' && SAFE_BINDING_MESSAGE.test(error.message))
    return error.message;
  if (
    error.httpStatus !== undefined &&
    (!Number.isInteger(error.httpStatus) || error.httpStatus < 100 || error.httpStatus > 599)
  )
    return undefined;
  if (
    error.projectConfiguration !== undefined &&
    !SAFE_PROJECT_CONFIGURATION.test(error.projectConfiguration)
  )
    return undefined;
  const status = error.httpStatus === undefined ? '' : ` (HTTP ${String(error.httpStatus)})`;
  const configuration =
    error.projectConfiguration === undefined
      ? ''
      : `, project configuration \`${error.projectConfiguration}\``;
  return `Secret resolution failed during ${error.phase}${status}${configuration}. No secret value was exposed.`;
}

/** Why a secret call was refused before its approval card, when the agent may know. */
export function snapshotRefusalMessage(toolName: string, error: unknown): string | undefined {
  // A refused destination names the secret and where it may go, never a value (ADR 0036).
  if (error instanceof SecretDestinationRefusedError) return error.message;
  return (toolName === 'verity_http_request' || toolName === 'verity_secret_run') &&
    error instanceof DopplerSecretResolutionError &&
    error.phase === 'Doppler binding'
    ? dopplerResolutionMessage(error)
    : undefined;
}
