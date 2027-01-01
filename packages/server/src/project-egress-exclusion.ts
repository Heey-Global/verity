/** Why one granted destination is not admitted. Fixed terms, safe to show and log. */
export const fenceExclusions = [
  'pending',
  'dns_failed',
  'not_public',
  'broker_required',
  'protected_address',
  'check_failed',
] as const;
export type ProjectFenceExclusion = (typeof fenceExclusions)[number];
