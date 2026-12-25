const messages = new Map<string, [string, string]>([
  [
    'identity-timeout',
    [
      'Identity check timed out',
      'The identity helper did not provide a valid response within 2 minutes. Ask your server administrator to check that the helper is running.',
    ],
  ],
  [
    'repository-locked',
    [
      'Backup lock unavailable',
      'Check for another backup or maintenance operation before retrying.',
    ],
  ],
  [
    'destination-unavailable',
    [
      'Backup folder unavailable',
      'Ask your administrator to check the backup mount and its identity marker.',
    ],
  ],
  [
    'incomplete',
    [
      'Some projects are incomplete',
      'Check project access and Git data, wait for writes to finish and try again.',
    ],
  ],
  ['space', ['Not enough space', 'Check available space on the backup destination and server.']],
  [
    'staging-space',
    ['Not enough temporary space', 'Free space on the server for temporary Git copies.'],
  ],
  [
    'database-disconnected',
    [
      'Database connection lost',
      'Ask your administrator to check the database logs at the time of this attempt.',
    ],
  ],
  [
    'inventory',
    [
      'Inventory check failed',
      'Ask your administrator to check the database schema and project inventory.',
    ],
  ],
  [
    'git-ownership',
    [
      'Unrecognized Git directory',
      'Ask your administrator to check which project owns each Git directory before retrying.',
    ],
  ],
  [
    'unreadable',
    [
      'Backup data inaccessible',
      'Check that the server can access the required files and folders.',
    ],
  ],
  [
    'file-changed',
    ['File changed during backup', 'Wait for active writes to finish before retrying.'],
  ],
  [
    'size-limit',
    [
      'Backup limit reached',
      'Ask your administrator to check the number of files and the size of the backup manifest.',
    ],
  ],
  [
    'deadline',
    ['Backup time limit reached', 'Let a scheduled backup finish before retrying an upgrade.'],
  ],
  [
    'interrupted',
    [
      'Backup interrupted',
      'Check that the server is running and wait for the next scheduled backup.',
    ],
  ],
]);
const stages = new Map(
  Object.entries({
    waiting: 'waiting for another operation',
    preparation: 'preparing the backup',
    identity: 'checking server identity',
    staging: 'preparing temporary storage',
    destination: 'checking the backup folder',
    database: 'exporting the database',
    inventory: 'checking the inventory',
    files: 'reading files',
    git: 'copying Git data',
    publication: 'saving the backup',
  }),
);
export function diagnosticText(failure: { reason: string; stage: string }) {
  const known = messages.get(failure.reason);
  const stage = stages.get(failure.stage);
  if (known) return { title: known[0], message: known[1] };
  return {
    title: stage ? 'Backup failed while ' + stage : 'Backup failed',
    message: 'Ask your administrator to check the server log for this attempt.',
  };
}
