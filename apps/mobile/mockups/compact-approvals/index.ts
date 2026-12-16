import Delay from './delay';
import Exception from './exception';
import type { MockupSpec } from '../types';
import Verity from './verity';
import Pending from './pending';
import History from './history';
import Expanded from './expanded';
export const compactApprovalsSpec: MockupSpec = {
  id: 'compact-approvals',
  title: 'Compact approvals',
  screens: {
    delay: { title: 'Matrix Paul Chat', Component: Delay },
    exception: { title: 'Matrix Paul Chat', Component: Exception },
    verity: { title: 'Cluster Check', Component: Verity },
    pending: { title: 'Cluster Check', Component: Pending },
    history: { title: 'Cluster Check', Component: History },
    expanded: { title: 'Cluster Check', Component: Expanded },
  },
};
