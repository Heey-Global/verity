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
