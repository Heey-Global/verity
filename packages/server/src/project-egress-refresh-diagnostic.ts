import {
  EgressDockerReadError,
  EgressDockerReadTimeoutError,
} from './project-egress-docker-read.js';
import { ProjectFenceTransactionError } from './project-egress-fence.js';
import { DockerError } from './docker.js';
import { ProjectEgressHealthError } from './project-egress-health.js';

type RefreshStep =
  | 'inventory-verification'
  | 'docker-runtime-registration'
  | 'grant-read'
  | 'docker-attachment-inspection'
  | 'netfilter-apply';

class RefreshStepError extends Error {
  constructor(
    readonly step: RefreshStep,
    cause: unknown,
  ) {
    super('Direct admission step failed', { cause });
  }
}

export async function refreshStep<T>(step: RefreshStep, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new RefreshStepError(step, error);
  }
}

// Subprocess failures can include full commands, stdout and stderr. Journal only fixed
// classifications derived from the error and keep the original cause in memory.
export function refreshDiagnostic(cause: unknown) {
  if (cause instanceof AggregateError && cause.cause !== undefined) {
    return {
      ...classifyRefreshFailure(cause.cause),
      revocation: classifyRefreshFailure(cause.errors[1]),
    };
  }
  return classifyRefreshFailure(cause);
}

function classifyRefreshFailure(cause: unknown) {
  const step = cause instanceof RefreshStepError ? cause.step : 'packet-admission';
  const error: unknown = cause instanceof RefreshStepError ? cause.cause : cause;
  if (error instanceof ProjectEgressHealthError)
    return { step, failure: 'health', detail: error.reason };
  if (error instanceof ProjectFenceTransactionError)
    return {
      step,
      failure: 'netfilter',
      detail: error.evidence.timedOut ? 'timeout' : 'transaction-failed',
      exitCode: error.evidence.exitCode,
    };
  if (error instanceof EgressDockerReadError)
    return { step, failure: 'docker', detail: 'http-error', httpStatus: error.status };
  if (error instanceof EgressDockerReadTimeoutError)
    return { step, failure: 'docker', detail: 'inspection-timeout' };
  if (error instanceof DockerError) return { step, failure: 'docker', detail: error.kind };
  if (typeof error === 'object' && error !== null && 'killed' in error && error.killed === true)
    return { step, failure: 'subprocess', detail: 'terminated' };
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'number'
  )
    return { step, failure: 'subprocess', detail: 'nonzero-exit', exitCode: error.code };
  return { step, failure: error instanceof Error ? 'error' : 'unknown' };
}
