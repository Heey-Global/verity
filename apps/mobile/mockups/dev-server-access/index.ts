import type { MockupSpec } from '../types';
import Unsigned from './unsigned';
import Protected from './protected';
import Again from './again';
export const devServerAccessSpec: MockupSpec = {
  id: 'dev-server-access',
  title: 'Dev server access',
  screens: {
    unsigned: { title: 'Shop', Component: Unsigned },
    protected: { title: 'Shop', Component: Protected },
    again: { title: 'Shop', Component: Again },
  },
};
