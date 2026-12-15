import type { MockupSpec } from '../types';
import AuditDetail from './audit-detail';
import Logs from './logs';
import ProjectNetwork from './project-network';
import ProjectSettings from './project-settings';
import Sandbox from './sandbox';
import Server from './server';

export const networkProtectionSpec: MockupSpec = {
  id: 'network-protection',
  title: 'Network protection',
  screens: {
    server: { title: 'Network protection', Component: Server },
    'project-settings': { title: 'Project settings', Component: ProjectSettings },
    sandbox: { title: 'Sandbox', Component: Sandbox },
    'project-network': { title: 'Project network', Component: ProjectNetwork },
    logs: { title: 'Network logs', Component: Logs },
    'audit-detail': { title: 'Log entry', Component: AuditDetail },
  },
};
