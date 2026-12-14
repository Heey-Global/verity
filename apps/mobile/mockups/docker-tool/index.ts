import type { MockupSpec } from '../types';
import DockerExec from './exec';
import DockerLogs from './logs';

export const dockerToolSpec: MockupSpec = {
  id: 'docker-tool',
  title: 'Docker approvals',
  screens: {
    logs: { title: 'Session', Component: DockerLogs },
    exec: { title: 'Session', Component: DockerExec },
  },
};
