/** A non-2xx response from the server. `status` lets the UI map 404→not-found,
 * 409→busy, 400→invalid, etc. The `message` is the server's sanitized `error`. */
export class VerityApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    opts: { requiresConfirmation?: boolean; warnings?: string[]; code?: string | undefined } = {},
  ) {
    super(message);
    this.name = 'VerityApiError';
    this.requiresConfirmation = opts.requiresConfirmation === true;
    this.warnings = opts.warnings ?? [];
    this.code = opts.code;
  }

  readonly requiresConfirmation: boolean;
  readonly warnings: string[];
  readonly code: string | undefined;
}

/**
 * Whether a `/secret/init|unlock` rejection means "this device is not paired"
 * rather than "wrong master password". Both answer 401, but the pairing check
 * runs BEFORE the password is compared, so only this one is unfixable by
 * retyping. The server wording is pinned by a guard in the server suite.
 */
export function isDevicePairingRequiredError(error: unknown): error is VerityApiError {
  return (
    error instanceof VerityApiError &&
    error.status === 401 &&
    error.message === 'valid device pairing is required'
  );
}

/** The exact body the server's auth gate sends when it refuses a bearer it
 *  does not know (unknown, expired or revoked). Other 401s from gated routes —
 *  a missing user profile, a team route wanting a device credential, a relay in
 *  front of the server — say nothing about the bearer, and treating them as a
 *  rejection wiped valid device credentials. Pinned by a server guard. */
export const BEARER_REJECTED_MESSAGE = 'unauthorized';

/** Pull the server's sanitized `{ error }` out of a non-2xx body, falling back
 * to a status-derived message when there's no JSON. */
export async function errorPayload(
  res: Response,
): Promise<{ message: string; requiresConfirmation: boolean; warnings: string[]; code?: string }> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && 'error' in body) {
      const { error } = body;
      if (typeof error === 'string') {
        return {
          message: error,
          requiresConfirmation: false,
          warnings: [],
          ...('code' in body && typeof body.code === 'string' ? { code: body.code } : {}),
        };
      }
    }
    if (body && typeof body === 'object' && 'requiresConfirmation' in body && 'warnings' in body) {
      const { requiresConfirmation, warnings } = body;
      if (
        requiresConfirmation === true &&
        Array.isArray(warnings) &&
        warnings.every((warning) => typeof warning === 'string')
      ) {
        return {
          message: warnings.join('\n\n') || 'Confirmation required',
          requiresConfirmation: true,
          warnings,
        };
      }
    }
  } catch {
    // no/!JSON body — fall through to the status-based message
  }
  return {
    message: res.statusText || `HTTP ${String(res.status)}`,
    requiresConfirmation: false,
    warnings: [],
  };
}
