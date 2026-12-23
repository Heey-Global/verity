import type { MockupSpec } from '../types';
import Scheduled from './scheduled';
import Waiting from './waiting';
import Confirm from './confirm';
import Queued from './queued';
import Building from './building';
import Switching from './switching';
import Updated from './updated';
import Failed from './failed';
import Details from './details';
import Automatic from './automatic';
import Attention from './attention';
import PauseConfirm from './pause';
import RebuildConfirm from './rebuild';
import Panel from './panel';
export const updateFlowSpec: MockupSpec = {
  id: 'update-flow',
  title: 'Sandbox update lifecycle',
  screens: {
    scheduled: { title: 'Sandbox', Component: Scheduled },
    waiting: { title: 'Sandbox', Component: Waiting },
    confirm: { title: 'Sandbox', Component: Confirm },
    queued: { title: 'Sandbox', Component: Queued },
    building: { title: 'Sandbox', Component: Building },
    switching: { title: 'Sandbox', Component: Switching },
    updated: { title: 'Sandbox', Component: Updated },
    failed: { title: 'Sandbox', Component: Failed },
    details: { title: 'Sandbox', Component: Details },
    automatic: { title: 'Home', Component: Automatic },
    attention: { title: 'Home', Component: Attention },
    pause: { title: 'Sandbox', Component: PauseConfirm },
    rebuild: { title: 'Sandbox', Component: RebuildConfirm },
    panel: { title: 'Home', Component: Panel },
  },
};
