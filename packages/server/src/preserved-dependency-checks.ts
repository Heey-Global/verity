import type { BigIntStats } from 'node:fs';

// Shared by backup and reclamation without loading the installation runtime.
export const PRESERVED_COPY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function checkDependencyFile(
  local: BigIntStats,
  shared: BigIntStats,
  preserved: boolean,
  inventoryTime?: bigint,
) {
  if (
    preserved &&
    local.isFile() &&
    shared.isFile() &&
    local.dev === shared.dev &&
    local.ino === shared.ino &&
    ((local.mode & 0o222n) !== 0n || inventoryTime === undefined || local.mtimeNs >= inventoryTime)
  )
    throw new Error('Dependency shares a file that may have changed since central installation');
  if (
    !local.isFile() ||
    !shared.isFile() ||
    local.size !== shared.size ||
    // Shared inventories are read-only; write bits never carry an edit.
    (local.mode & 0o555n) !== (shared.mode & 0o555n)
  )
    throw new Error('Dependency has local edits or no shared copy');
}
