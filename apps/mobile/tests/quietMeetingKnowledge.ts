// A meeting knowledge hook that offers and binds nothing. Screen tests whose partial
// client mocks lack `meetingKnowledge` use it; the binding has its own tests
// (useMeetingKnowledge, MeetingKnowledgeSection).
import type { MeetingKnowledge } from '../lib/useMeetingKnowledge';

export function useMeetingKnowledge(): MeetingKnowledge {
  return {
    choices: null,
    project: null,
    reason: null,
    choose: () => {},
    bind: () => {},
    unbound: null,
    problem: () => null,
  };
}
