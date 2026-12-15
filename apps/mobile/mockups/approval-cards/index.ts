import type { MockupSpec } from '../types';
import DiagnosticsMockup from './diagnostics';
import FirewallMockup from './firewall';
import PlanExpandedMockup from './plan';
import PlanCollapsedMockup from './plan-collapsed';
import ProgressMockup from './progress';
import SecretMockup from './secret';
import UnknownToolMockup from './unknown';

/**
 * One approval card for every request and the plan: icon with the request's
 * state mark, a title in plain words, collapsible, bounded in height, and never
 * raw JSON. Sample content only.
 */
export const approvalCardsSpec: MockupSpec = {
  id: 'approval-cards',
  title: 'Approval cards',
  screens: {
    diagnostics: { title: 'Session', Component: DiagnosticsMockup },
    progress: { title: 'Session', Component: ProgressMockup },
    plan: { title: 'Session', Component: PlanExpandedMockup },
    'plan-collapsed': { title: 'Session', Component: PlanCollapsedMockup },
    firewall: { title: 'Session', Component: FirewallMockup },
    secret: { title: 'Session', Component: SecretMockup },
    unknown: { title: 'Session', Component: UnknownToolMockup },
  },
};
