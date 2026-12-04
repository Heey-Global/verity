import type { MockupSpec } from '../types';
import AdminDetail from './admin-detail';
import AdminList from './admin-list';
import PersonDetail from './person-detail';
import PersonList from './person-list';

export const accountSignInSpec: MockupSpec = {
  id: 'account-sign-in',
  title: 'AI account sign-in state',
  screens: {
    'admin-list': { title: 'Managed AI accounts', Component: AdminList },
    'admin-detail': { title: 'Max 20x', Component: AdminDetail },
    'person-list': { title: 'AI Account', Component: PersonList },
    'person-detail': { title: 'Claude', Component: PersonDetail },
  },
};
