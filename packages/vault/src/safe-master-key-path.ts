/** Where the gateway keeps the Safe master key. The gateway and the host reset of
 *  ADR 0038 both read it here, so the reset finds the registry the gateway uses. */
export function configuredSafeMasterKeyPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.VERITY_SAFE_MASTER_KEY_PATH ?? '/var/lib/verity-agent-gateway/safe-master.key';
}
