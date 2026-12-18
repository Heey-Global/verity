import type { MockupSpec } from '../types';
import AssistantAccessMockup from './assistant-access';
import MeetingAnswerMockup from './meeting-answer';
import MeetingStartMockup from './meeting-start';
import PanelMockup from './panel';
import PanelApprovalMockup from './panel-approval';

/**
 * Project knowledge in the assistant and in live meetings: which project a
 * meeting draws on, answers with their sources, what the assistant's project
 * access includes, and the mail approval after a turn that read knowledge.
 * Sample content only; nothing here talks to a server.
 */
export const knowledgeAnswersSpec: MockupSpec = {
  id: 'knowledge-answers',
  title: 'Project knowledge in the assistant and live meetings',
  screens: {
    'meeting-start': { title: 'Live meeting', Component: MeetingStartMockup },
    'meeting-answer': { title: 'Live meeting', Component: MeetingAnswerMockup },
    'assistant-access': { title: 'Assistant', Component: AssistantAccessMockup },
    panel: { title: 'Verity', Component: PanelMockup },
    'panel-approval': { title: 'Verity', Component: PanelApprovalMockup },
  },
};
