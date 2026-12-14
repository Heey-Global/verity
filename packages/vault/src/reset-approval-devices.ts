import { stat } from 'node:fs/promises';
import { requestApprovalDeviceReset, safeApprovalStatePath } from './safe-approval-devices.js';
import { configuredSafeMasterKeyPath } from './safe-master-key-path.js';

/**
 * Host command for a lost last approval device (ADR 0038): asks the Safe to clear its
 * registry, so the next enrollment is trusted on first use again. It runs inside the
 * gateway container, where only someone with access to the host can start it:
 *
 *   docker compose exec verity-agent-gateway node packages/vault/dist/reset-approval-devices.js
 *
 * It leaves a marker beside the registry, which the gateway applies and logs before its
 * next registry operation; the gateway remains the only writer of the registry itself.
 */
const masterKeyPath = configuredSafeMasterKeyPath();
try {
  await stat(masterKeyPath);
} catch {
  // A marker anywhere else would reset nothing while reporting success.
  console.error(
    `verity-agent-gateway: no Safe master key at ${masterKeyPath}; set VERITY_SAFE_MASTER_KEY_PATH to the gateway's key path. Nothing was reset.`,
  );
  process.exit(1);
}
const requested = await requestApprovalDeviceReset({ path: safeApprovalStatePath(masterKeyPath) });
console.warn(
  requested
    ? 'verity-agent-gateway: reset of the approval devices requested. The Safe clears them before its next registry operation; the next device to enroll is then trusted on first use.'
    : 'verity-agent-gateway: a reset of the approval devices is already pending.',
);
