import { resetApprovalDevices, safeApprovalStatePath } from './safe-approval-devices.js';

/**
 * Host command for a lost last approval device (ADR 0038): clears the Safe's registry so
 * the next enrollment is trusted on first use again. It runs inside the gateway container,
 * where only someone with access to the host can start it:
 *
 *   docker compose exec verity-agent-gateway node packages/vault/dist/reset-approval-devices.js
 *
 * The reset is recorded in the registry file's log, which no Safe socket operation can change.
 */
const masterKeyPath =
  process.env.VERITY_SAFE_MASTER_KEY_PATH ?? '/var/lib/verity-agent-gateway/safe-master.key';
const removed = await resetApprovalDevices({ path: safeApprovalStatePath(masterKeyPath) });
console.warn(
  `verity-agent-gateway: approval devices reset on the host; ${String(removed)} device(s) removed. The next device to enroll is trusted on first use.`,
);
