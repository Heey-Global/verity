import type { DeviceSignedApproval } from '@verity/secret-contracts';

/** Body for `POST /sessions/:id/permissions/:toolUseId` (#149/#27): the operator's
 * mid-turn allow/deny answer for the parked tool. `allow` may carry an edited
 * `updatedInput` (the tool runs with it); `deny` may carry a `message` shown to the
 * model as the rejection reason. A per-tool RUNTIME decision, never a bypass of the
 * §5b permission invariants. Mirrors the server's `permissionDecisionBody`. */
export type PermissionDecision =
  | {
      behavior: 'allow';
      updatedInput?: Record<string, unknown>;
      /** Standing grant for the same (alias, tool, target), ADR 0011 D2; absent = once. ADR
       * 0036: `rememberDestination` keeps the host, `plaintextAcknowledged` the warning seen. */
      scope?: 'once' | 'session' | 'project' | 'forever';
      rememberDestination?: true;
      plaintextAcknowledged?: true;
      /** The statement a registered device signed for a protected secret (ADR 0038);
       *  allowed once only, for the request as shown. */
      deviceApproval?: DeviceSignedApproval;
    }
  | { behavior: 'deny'; message?: string };
