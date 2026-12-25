export class BackupFileChangedError extends Error {
  constructor() {
    super('Backup file changed during capture');
    this.name = 'BackupFileChangedError';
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
