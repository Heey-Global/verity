type RefreshStep =
  | 'direct-revocation'
  | 'transport-containment'
  | 'inventory-verification'
  | 'docker-runtime-registration'
  | 'grant-read'
  | 'docker-attachment-inspection'
  | 'netfilter-apply';

export class RefreshStepError extends Error {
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
