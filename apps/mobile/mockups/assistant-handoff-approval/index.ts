import type { MockupSpec } from '../types';
import Briefing from './briefing';
import Done from './done';
import Sent from './sent';
import Waiting from './waiting';

export const assistantHandoffApprovalSpec: MockupSpec = {
  id: 'assistant-handoff-approval',
  title: 'Project handoff approval',
  screens: {
    waiting: { title: 'Project handoff', Component: Waiting },
    briefing: { title: 'Expanded briefing', Component: Briefing },
    sent: { title: 'In progress', Component: Sent },
    done: { title: 'Done', Component: Done },
  },
};
