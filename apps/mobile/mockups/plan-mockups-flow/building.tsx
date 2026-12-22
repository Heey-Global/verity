import { sessionProgress } from '@verity/mobile';

import type { BranchPullRequest } from '../../hooks/useBranches';
import { FlowSession } from './parts';

/**
 * After "Build mockups": the agent builds the screens, and the bar keeps the
 * work in Plan. Code stays pending until the user starts the implementation.
 */
export default function BuildingMockup() {
  const base = sessionProgress<BranchPullRequest>({
    pullRequests: [],
    planning: 'active',
    planWaiting: false,
    mockups: undefined,
    todo: null,
    branchPullRequest: undefined,
    working: true,
  })!;
  return (
    <FlowSession
      messages={[
        { from: 'user', text: 'Plan first, with mockups.' },
        { from: 'agent', text: 'The plan with three mockup screens is ready for you.' },
        { from: 'user', text: 'Build mockups' },
        { from: 'agent', text: 'I am building the three screens: Home, Spec and Spec · desktop.' },
      ]}
      progress={{ ...base, title: 'Building mockups', meta: '3 screens' }}
    />
  );
}
