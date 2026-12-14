import type { MockupSpec } from '../types';
import ApprovalCard from './approval-card';
import Logs from './logs';
import ProjectNetwork from './project-network';

export const networkApprovalsSpec: MockupSpec = {
  id: 'network-approvals',
  title: 'Network approvals',
  screens: {
    'approval-card': { title: 'Session', Component: ApprovalCard },
    'project-network': { title: 'Network', Component: ProjectNetwork },
    logs: { title: 'Logs', Component: Logs },
  },
};
