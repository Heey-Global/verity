import type { MockupSpec } from '../types';
import Scheduled from './scheduled';
import Idle from './idle';
import Servers from './servers';
import ServersConfirm from './servers-confirm';
import Session from './session';
import SessionConfirm from './session-confirm';
import Checking from './checking';
import Unconfirmed from './unconfirmed';
import Queued from './queued';
import Building from './building';
import Switching from './switching';
import Updated from './updated';
import Failed from './failed';
import Storage from './storage';
import HomeQuiet from './home-quiet';
import HomeWaiting from './home-waiting';
import HomeFailed from './home-failed';
export const updateBlockersSpec: MockupSpec = {
  id: 'update-blockers',
  title: 'Sandbox update blockers',
  screens: {
    scheduled: { title: 'Sandbox', Component: Scheduled },
    idle: { title: 'Sandbox', Component: Idle },
    servers: { title: 'Sandbox', Component: Servers },
    'servers-confirm': { title: 'Sandbox', Component: ServersConfirm },
    session: { title: 'Sandbox', Component: Session },
    'session-confirm': { title: 'Sandbox', Component: SessionConfirm },
    checking: { title: 'Sandbox', Component: Checking },
    unconfirmed: { title: 'Sandbox', Component: Unconfirmed },
    queued: { title: 'Sandbox', Component: Queued },
    building: { title: 'Sandbox', Component: Building },
    switching: { title: 'Sandbox', Component: Switching },
    updated: { title: 'Sandbox', Component: Updated },
    failed: { title: 'Sandbox', Component: Failed },
    storage: { title: 'Sandbox', Component: Storage },
    'home-quiet': { title: 'Home', Component: HomeQuiet },
    'home-waiting': { title: 'Home', Component: HomeWaiting },
    'home-failed': { title: 'Home', Component: HomeFailed },
  },
};
