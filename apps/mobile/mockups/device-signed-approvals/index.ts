import CanaryNotification from './canary-notification';
import StopConfirmation from './stop-confirmation';
import DeviceUnavailable from './device-unavailable';
import DeviceSetup from './device-setup';
import BrowserApproval from './browser-approval';
import BrowserEmergencyStop from './browser-emergency-stop';
import DevServerApproval from './dev-server-approval';
import DevServerApprovalExpired from './dev-server-approval-expired';
import CliApproval from './cli-approval';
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
    'canary-notification': { title: 'Foreground canary alert', Component: CanaryNotification },
    'stop-confirmation': { title: 'Confirm project stop', Component: StopConfirmation },
    'device-unavailable': { title: 'Unsupported device', Component: DeviceUnavailable },
    'device-setup': { title: 'First approval device', Component: DeviceSetup },
    'browser-approval': { title: 'Browser approval', Component: BrowserApproval },
    'dev-server-approval': { title: 'Dev-server approval', Component: DevServerApproval },
    'dev-server-approval-expired': {
      title: 'Approval expired',
      Component: DevServerApprovalExpired,
    },
    'cli-approval': { title: 'CLI approval', Component: CliApproval },
    approval: { title: 'Device approval', Component: Approval },
    'secret-detail': { title: 'Secret protection', Component: SecretDetail },
    devices: { title: 'Approval devices', Component: Devices },
    'browser-emergency-stop': {
      title: 'Emergency stop in browser',
      Component: BrowserEmergencyStop,
    },
    'emergency-stop': { title: 'Emergency stop', Component: EmergencyStop },
    'canary-alert': { title: 'Canary alert', Component: CanaryAlert },
  },
};
