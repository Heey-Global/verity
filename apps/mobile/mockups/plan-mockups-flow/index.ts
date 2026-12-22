import type { MockupSpec } from '../types';
import BuildingMockup from './building';
import ImplementingMockup from './implementing';
import PlanCardMockup from './plan-card';
import ReviewMockup from './review';

/**
 * Mockups belong to Plan: a plan with mockups offers "Build mockups", the bar
 * keeps Plan open while they are built and reviewed, and "Implement plan" in
 * the review starts the code. Sample content only.
 */
export const planMockupsFlowSpec: MockupSpec = {
  id: 'plan-mockups-flow',
  title: 'Mockups as part of the plan',
  screens: {
    'plan-card': { title: 'Website', Component: PlanCardMockup },
    building: { title: 'Website', Component: BuildingMockup },
    review: { title: 'Review', Component: ReviewMockup },
    implementing: { title: 'Website', Component: ImplementingMockup },
  },
};
