import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Raised instead of creating a master key in a directory that is not its own mount. The
 * image ships the state directory empty, so a gateway started without its volume would
 * otherwise create a key in the container layer and lose it, with every value sealed
 * under it, the next time the container is recreated.
 */
export class SafeStateNotMountedError extends Error {
  readonly code = 'state volume not mounted';
  constructor() {
    super('The Safe state directory is not a mounted volume.');
    this.name = 'SafeStateNotMountedError';
  }
}

/**
 * Whether `directory` is a mount point. `/proc/self/mountinfo` names bind mounts as well
 * as volumes; where it cannot be read, a device change against the parent decides.
 */
export async function isMountPoint(
  directory: string,
  mountinfo: () => Promise<string> = () => readFile('/proc/self/mountinfo', 'utf8'),
): Promise<boolean> {
  const resolved = await realpath(directory);
  let table: string | undefined;
  try {
    table = await mountinfo();
  } catch {
    table = undefined;
  }
  if (table !== undefined) {
    return table.split('\n').some((line) => {
      // Field 5 is the mount point, with spaces and the like written as octal escapes.
      const target = line.split(' ')[4];
      return target !== undefined && unescapeMountPath(target) === resolved;
    });
  }
  const [own, parent] = await Promise.all([stat(resolved), stat(dirname(resolved))]);
  return own.dev !== parent.dev;
}

function unescapeMountPath(path: string): string {
  return path.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(parseInt(octal, 8)),
  );
}

/** Where the gateway keeps the Safe master key. The gateway and the host reset of
 *  ADR 0038 both read it here, so the reset finds the registry the gateway uses. */
export function configuredSafeMasterKeyPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.VERITY_SAFE_MASTER_KEY_PATH ?? '/var/lib/verity-agent-gateway/safe-master.key';
}
