import type { MockupSpec } from '../types';
import AddThis from './add-this';
import Browser from './browser';
import Expired from './expired';
import FirstAllow from './first-allow';
import IpadDone from './ipad-done';
import IpadWaiting from './ipad-waiting';
import IphoneConfirm from './iphone-confirm';
import List from './list';
import OnlyOne from './only-one';
import Remove from './remove';
import Settings from './settings';

export const safeApprovalDevicesSpec: MockupSpec = {
  id: 'safe-approval-devices',
  title: 'Secret approvals on your devices',
  screens: {
    'first-allow': { title: 'First device: use this iPhone', Component: FirstAllow },
    'ipad-waiting': { title: 'iPad: confirm on your iPhone', Component: IpadWaiting },
    'iphone-confirm': { title: 'iPhone: confirm the iPad', Component: IphoneConfirm },
    'ipad-done': { title: 'iPad set up', Component: IpadDone },
    expired: { title: 'Numbers expired', Component: Expired },
    settings: { title: 'Settings entry', Component: Settings },
    list: { title: 'Devices that approve', Component: List },
    'add-this': { title: 'Add this device', Component: AddThis },
    remove: { title: 'Remove a device', Component: Remove },
    'only-one': { title: 'Only one device', Component: OnlyOne },
    browser: { title: 'Web browser', Component: Browser },
  },
};
