import type { MockupSpec } from '../types';
import NewKeyRequired from './new-key-required';
import Premium from './premium';
import Setup from './setup';
import StatusCurrent from './status-current';
import StatusNoPremium from './status-no-premium';
import StatusOff from './status-off';
import StatusProblem from './status-problem';
import StatusUploading from './status-uploading';
import TurnOn from './turn-on';

export const offsiteBackupSpec: MockupSpec = {
  id: 'offsite-backup',
  title: 'Backup locations',
  screens: {
    setup: { title: 'Set up backup', Component: Setup },
    'status-no-premium': { title: 'Backup without Premium', Component: StatusNoPremium },
    'status-off': { title: 'Backup, Verity Backup off', Component: StatusOff },
    'status-uploading': { title: 'Backup, uploading', Component: StatusUploading },
    'status-current': { title: 'Backup, up to date', Component: StatusCurrent },
    'status-problem': { title: 'Backup, Verity Backup problem', Component: StatusProblem },
    'turn-on': { title: 'Turn on Verity Backup', Component: TurnOn },
    'new-key-required': { title: 'New recovery key required', Component: NewKeyRequired },
    premium: { title: 'Verity Premium', Component: Premium },
  },
};
