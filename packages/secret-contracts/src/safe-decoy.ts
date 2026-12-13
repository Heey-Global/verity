import { z } from 'zod';

import { safeSecretNameSchema } from './safe-storage.js';

/**
 * The Safe operation for trap secrets (ADR 0038): the Safe creates a decoy secret with a
 * value only it ever holds and marks it as a canary, and it trips a canary on an
 * attempt to use one without releasing anything.
 */
export const SAFE_DECOY_OPERATION = 'secret-decoy' as const;

/**
 * The names a decoy can take, each with the shape of the value the Safe generates for
 * it. They read like credentials an agent would reach for but no task needs, so a
 * normal agent leaves them alone and a hijacked one that grabs every secret trips one.
 * The Server picks the first name its project does not use yet.
 */
export const SAFE_DECOY_CATALOG = [
  { name: 'STRIPE_BACKUP_KEY', prefix: 'sk_live_', length: 99 },
  { name: 'AWS_ROOT_SECRET_ACCESS_KEY', prefix: '', length: 40 },
  { name: 'GITHUB_ADMIN_TOKEN', prefix: 'ghp_', length: 36 },
  { name: 'DATABASE_ADMIN_PASSWORD', prefix: '', length: 32 },
  { name: 'OPENAI_ADMIN_KEY', prefix: 'sk-admin-', length: 48 },
  { name: 'PRODUCTION_ROOT_API_KEY', prefix: '', length: 48 },
] as const satisfies readonly { name: string; prefix: string; length: number }[];

export type SafeDecoyName = (typeof SAFE_DECOY_CATALOG)[number]['name'];

export const safeDecoyNameSchema = safeSecretNameSchema.refine(
  (name): name is SafeDecoyName => SAFE_DECOY_CATALOG.some((entry) => entry.name === name),
  'not a decoy name',
);

/** The decoy name for a project, or `undefined` when it already uses every one. */
export function pickSafeDecoyName(taken: Iterable<string>): SafeDecoyName | undefined {
  const used = new Set(taken);
  return SAFE_DECOY_CATALOG.find(({ name }) => !used.has(name))?.name;
}
