/**
 * Why a gateway call failed, for the request log only.
 *
 * The caller is told a deliberately short tool error ("Verity could not serve this call."),
 * and the audit trail keeps only the rejection kind. Without this note the request log
 * said `outcome: "error"` and nothing else, so a call that failed after a person had
 * already waited on its card could not be told apart from a denial, a retired turn or an
 * exception in the tool itself. The note rides on the response object instead of its
 * body, so nothing here ever reaches the caller.
 */
export interface McpGatewayCallFailure {
  /** The rejection kind the audit record carries, when the call was refused. */
  rejection?: string;
  /**
   * The class (and `code`, when it has one) of the exception behind a generic error. Not
   * its message: a tool's exception can quote a provider's answer, and a secret in it must
   * not reach the request log any more than the caller.
   */
  error?: { name: string; code?: string };
}

const NAME_LOG_LIMIT = 100;
const failures = new WeakMap<object, McpGatewayCallFailure>();

function describe(error: unknown): { name: string; code?: string } {
  if (!(error instanceof Error)) return { name: typeof error };
  const code = (error as { code?: unknown }).code;
  return {
    name: (error.constructor?.name || error.name).slice(0, NAME_LOG_LIMIT),
    ...(typeof code === 'string' || typeof code === 'number'
      ? { code: String(code).slice(0, NAME_LOG_LIMIT) }
      : {}),
  };
}

/** Attach (or extend) the failure note of `response` and hand the response back. */
export function noteGatewayFailure<T extends object>(
  response: T,
  failure: { rejection?: string; error?: unknown },
): T {
  const previous = failures.get(response) ?? {};
  failures.set(response, {
    ...previous,
    ...(failure.rejection === undefined ? {} : { rejection: failure.rejection }),
    ...(failure.error === undefined ? {} : { error: describe(failure.error) }),
  });
  return response;
}

/** The failure noted on `response`, if any. */
export function gatewayCallFailure(response: object): McpGatewayCallFailure | undefined {
  return failures.get(response);
}
