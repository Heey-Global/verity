import type { MockupSpec } from '../types';
import Account from './account';
import AccountModels from './account-models';
import Accounts from './accounts';
import Add from './add';
import ManagedAccounts from './managed-accounts';
import MemberManaged from './member-managed';
import Shared from './shared';
import SharedAccess from './shared-access';

export const openCodeUnifiedSpec: MockupSpec = {
  id: 'opencode-unified',
  title: 'Unified OpenCode providers',
  screens: {
    accounts: { title: 'AI Account', Component: Accounts },
    add: { title: 'Add OpenCode account', Component: Add },
    account: { title: 'Own OpenCode account', Component: Account },
    'account-models': { title: 'Own OpenCode account – models', Component: AccountModels },
    shared: { title: 'Shared OpenCode', Component: Shared },
    'shared-access': { title: 'Shared OpenCode – models and access', Component: SharedAccess },
    'managed-accounts': { title: 'Managed AI accounts', Component: ManagedAccounts },
    'member-managed': { title: 'Managed account (member)', Component: MemberManaged },
  },
};
