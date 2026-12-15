export class BuildStorageCapacityError extends Error {
  /** Free space as measured by the check that refused, when it measured any. */
  availableBytes?: number;
}

/** A capacity refusal that reclamation could not lift says what reclamation did,
 *  so the operator sees why a retry alone will not help. Other errors pass through. */
export function afterReclamation(refusal: unknown, outcome: string | void): unknown {
  if (!(refusal instanceof BuildStorageCapacityError) || !outcome) return refusal;
  return new BuildStorageCapacityError(`${refusal.message} ${outcome}`, { cause: refusal });
}

/** Whether a failure, or anything in its cause chain, is a build-storage
 *  capacity refusal: the one failure that released storage can resolve. */
export function isBuildStorageCapacityRefusal(error: unknown): boolean {
  for (let current = error, depth = 0; current !== undefined && depth < 8; depth++) {
    if (current instanceof BuildStorageCapacityError) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/** Reclamation is bounded: a build waiting for space must get an answer. */
export async function reclaimWithin(
  reclamation: Promise<string | void> | undefined,
  milliseconds: number,
): Promise<string | void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reclamation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Storage reclamation timed out; retry after cleanup finishes')),
          milliseconds,
        );
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
