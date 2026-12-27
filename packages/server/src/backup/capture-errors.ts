export class BackupFileChangedError extends Error {
  constructor() {
    super('Backup file changed during capture');
    this.name = 'BackupFileChangedError';
  }
}

/** A name the backup format cannot hold. Never quotes it: names are private. */
export class BackupPathError extends Error {
  constructor() {
    super('Unsafe backup path');
    this.name = 'BackupPathError';
  }
}

// A signed rescue snapshot was committed, but it cannot satisfy a scheduled
// success, normal restore or the pre-update gate.
export class IncompleteBackupError extends Error {
  constructor(readonly sequence: number) {
    super('Incomplete backup');
    this.name = 'IncompleteBackupError';
  }
}
