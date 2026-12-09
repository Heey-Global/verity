import type { MockupSpec } from '../types';
import Approval from './approval';
import CanaryAlert from './canary-alert';
import Devices from './devices';
import EmergencyStop from './emergency-stop';
import SecretDetail from './secret-detail';

export const deviceSignedApprovalsSpec: MockupSpec = {
  id: 'device-signed-approvals',
  title: 'Device-signed approvals',
  screens: {
    approval: { title: 'Device approval', Component: Approval },
    'secret-detail': { title: 'Secret protection', Component: SecretDetail },
    devices: { title: 'Approval devices', Component: Devices },
    'emergency-stop': { title: 'Emergency stop', Component: EmergencyStop },
    'canary-alert': { title: 'Canary alert', Component: CanaryAlert },
  },
};
