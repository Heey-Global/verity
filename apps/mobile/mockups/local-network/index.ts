import type { MockupSpec } from '../types';
import AfterUpdate from './after-update';
import AllowDevice from './allow-device';
import ApprovalCard from './approval-card';
import NetworkOpen from './network-open';
import ProjectNetwork from './project-network';
import SandboxWarning from './sandbox-warning';

export const localNetworkSpec: MockupSpec = {
  id: 'local-network',
  title: 'Local network access',
  screens: {
    'approval-card': { title: 'Session', Component: ApprovalCard },
    'project-network': { title: 'Network', Component: ProjectNetwork },
    'allow-device': { title: 'Network', Component: AllowDevice },
    'after-update': { title: 'Verity', Component: AfterUpdate },
    'sandbox-warning': { title: 'Sandbox', Component: SandboxWarning },
    'network-open': { title: 'Network', Component: NetworkOpen },
  },
};
