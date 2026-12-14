import type { MockupSpec } from '../types';
import AddSecret from './add-secret';
import Approval from './approval';
import DopplerApproval from './doppler-approval';
import CommandApproval from './command-approval';
import DeleteSecret from './delete-secret';
import Invite from './invite';
import KeyChanged from './key-changed';
import OtherProjects from './other-projects';
import ProjectSettings from './project-settings';
import SecretDetail from './secret-detail';
import Secrets from './secrets';
import SecretsEmpty from './secrets-empty';
import SecretsReadOnly from './secrets-read-only';

import AddDestination from './add-destination';
import SecretDestinations from './secret-destinations';
import NewDestinationManage from './new-destination-manage';
import NewDestinationMember from './new-destination-member';
import PlaceholderApproval from './placeholder-approval';
import PlaintextApproval from './plaintext-approval';
import MixedApproval from './mixed-approval';
import RequestedPlaintextApproval from './requested-plaintext-approval';
import DevServerPlaintextApproval from './dev-server-plaintext-approval';

export const secretSafeSpec: MockupSpec = {
  id: 'secret-safe',
  title: 'Secrets stored in Verity',
  screens: {
    'add-destination': { title: 'STRIPE_SECRET_KEY', Component: AddDestination },
    'secret-destinations': { title: 'STRIPE_SECRET_KEY', Component: SecretDestinations },
    'new-destination-manage': { title: 'Session', Component: NewDestinationManage },
    'new-destination-member': { title: 'Session', Component: NewDestinationMember },
    'placeholder-approval': { title: 'Session', Component: PlaceholderApproval },
    'mixed-approval': { title: 'Session', Component: MixedApproval },
    'requested-plaintext-approval': { title: 'Session', Component: RequestedPlaintextApproval },
    'dev-server-plaintext-approval': { title: 'Dev server', Component: DevServerPlaintextApproval },
    'plaintext-approval': { title: 'Session', Component: PlaintextApproval },
    'project-settings': { title: 'Project settings', Component: ProjectSettings },
    secrets: { title: 'Secrets', Component: Secrets },
    'secrets-empty': { title: 'Secrets', Component: SecretsEmpty },
    'secrets-read-only': { title: 'Secrets', Component: SecretsReadOnly },
    'add-secret': { title: 'Secrets', Component: AddSecret },
    'secret-detail': { title: 'STRIPE_SECRET_KEY', Component: SecretDetail },
    'other-projects': { title: 'Use in other projects', Component: OtherProjects },
    'delete-secret': { title: 'Secrets', Component: DeleteSecret },
    'key-changed': { title: 'Secrets', Component: KeyChanged },
    invite: { title: 'Invite to “Shop”', Component: Invite },
    approval: { title: 'Session', Component: Approval },
    'doppler-approval': { title: 'Session', Component: DopplerApproval },
    'command-approval': { title: 'Session', Component: CommandApproval },
  },
};
