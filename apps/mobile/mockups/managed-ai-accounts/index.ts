import type { MockupSpec } from '../types';
import Accounts from './accounts';
import AdminAccounts from './admin-accounts';
import AdminAssign from './admin-assign';
import ChatLimit from './chat-limit';
import ChatModel from './chat-model';
import HomeUsage from './home-usage';
import HomeUsageDetails from './home-usage-details';
import Invite from './invite';
import ManagedAccount from './managed-account';

export const managedAiAccountsSpec: MockupSpec = {
  id: 'managed-ai-accounts',
  title: 'Managed AI accounts',
  screens: {
    accounts: { title: 'AI Account', Component: Accounts },
    'managed-account': { title: 'Claude', Component: ManagedAccount },
    'admin-accounts': { title: 'Managed AI accounts', Component: AdminAccounts },
    'admin-assign': { title: 'Claude · Max 20x', Component: AdminAssign },
    invite: { title: 'Invite', Component: Invite },
    'home-usage': { title: 'Home', Component: HomeUsage },
    'home-usage-details': { title: 'Home', Component: HomeUsageDetails },
    'chat-model': { title: 'Session', Component: ChatModel },
    'chat-limit': { title: 'Session', Component: ChatLimit },
  },
};
