import type { MockupSpec } from '../types';
import Briefing from './briefing';
import Done from './done';
import NamedSent from './named-sent';
import NamedWaiting from './named-waiting';
import Sent from './sent';
import Waiting from './waiting';

export const assistantHandoffApprovalSpec: MockupSpec = {
  id: 'assistant-handoff-approval',
  title: 'Project handoff approval',
  screens: {
    waiting: { title: 'Project handoff', Component: Waiting },
    briefing: { title: 'Expanded briefing', Component: Briefing },
    sent: { title: 'In progress', Component: Sent },
    'named-waiting': { title: 'Handoff before approval', Component: NamedWaiting },
    'named-sent': { title: 'Handoff after approval', Component: NamedSent },
    done: { title: 'Done', Component: Done },
  },
};
