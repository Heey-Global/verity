import type { MockupSpec } from '../types';
import Account from './account';
import Accounts from './accounts';
import SelectedMembers from './selected-members';
import SwitchModel from './switch-model';

export const openCodeProvidersSpec: MockupSpec = {
  id: 'opencode-providers',
  title: 'OpenCode providers',
  screens: {
    accounts: { title: 'AI Account', Component: Accounts },
    account: { title: 'OpenCode account', Component: Account },
    'switch-model': { title: 'Switch model', Component: SwitchModel },
    'selected-members': { title: 'Selected members', Component: SelectedMembers },
  },
};
