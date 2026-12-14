import {
  EgressDockerReadError,
  EgressDockerReadTimeoutError,
} from './project-egress-docker-read.js';
import {
  ProjectFenceAttachmentChangedError,
  ProjectFenceTransactionError,
} from './project-egress-fence.js';
import { DockerError } from './docker.js';
import { ProjectEgressHealthError, ProjectEgressHostRefusal } from './project-egress-health.js';

type RefreshStep =
  | 'direct-revocation'
  | 'transport-containment'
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
export function refreshDiagnostic(refusal: ProjectEgressHostRefusal) {
  const pending: { error: unknown; step?: string; phase?: string }[] = [{ error: refusal }];
  const failures = [];
  for (let visited = 0; pending.length && visited < 64; visited++) {
    const { error, step, phase } = pending.shift()!;
    if (error instanceof AggregateError) {
      const members: unknown[] = error.errors;
      pending.unshift(
        ...members.slice(0, 4).map((member) => ({
          error: member,
          ...(step ? { step } : {}),
          ...(phase ? { phase } : {}),
        })),
      );
    } else if (error instanceof RefreshStepError) {
      const recovery = error.step === 'direct-revocation' || error.step === 'transport-containment';
      pending.unshift({
        error: error.cause,
        step: error.step,
        ...(recovery ? { phase: error.step } : phase ? { phase } : {}),
      });
    } else if (error instanceof ProjectEgressHostRefusal && error.cause !== undefined) {
      pending.unshift({
        error: error.cause,
        ...(error.reason === 'direct_transport_inspection_failed' &&
        !(error.cause instanceof AggregateError)
          ? { step: 'transport-inspection' }
          : step
            ? { step }
            : {}),
        ...(phase ? { phase } : {}),
      });
    } else {
      failures.push({
        ...classifyRefreshFailure(
          error,
          step ?? (failures.length ? 'recovery' : 'packet-admission'),
        ),
        ...(phase ? { phase } : {}),
      });
    }
  }
  const [primary, ...recovery] = failures;
  return {
    ...primary,
    ...(recovery.length ? { recovery } : {}),
    ...(pending.length ? { truncated: true } : {}),
  };
}

function classifyRefreshFailure(error: unknown, step: string) {
  if (error instanceof ProjectEgressHostRefusal)
    return {
      step: error.reason === 'direct_transport_changed' ? 'transport-inspection' : step,
      failure: 'refusal',
      detail: error.reason,
    };
  if (error instanceof ProjectEgressHealthError)
    return { step, failure: 'health', detail: error.reason };
  if (error instanceof ProjectFenceAttachmentChangedError)
    return { step: 'docker-attachment-inspection', failure: 'attachment-changed' };
  if (error instanceof ProjectFenceTransactionError)
    return {
      step: 'netfilter-apply',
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
