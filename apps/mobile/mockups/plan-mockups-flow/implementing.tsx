import { sessionProgress } from '@verity/mobile';

import type { BranchPullRequest } from '../../hooks/useBranches';
import { FlowSession } from './parts';

const TASKS = ['Plan overview', 'Checkout', 'Spec approval on Home', 'Tests'];

/** After "Implement plan" in the review: Plan is done and Code runs. */
export default function ImplementingMockup() {
  const progress = sessionProgress<BranchPullRequest>({
    pullRequests: [],
    planning: 'implemented',
    planWaiting: false,
    mockups: { state: 'approved', revision: 1, screens: [] },
    todo: {
      entries: TASKS.map((content, at) => ({
        content,
        status: at === 0 ? 'in_progress' : 'pending',
      })),
      completed: 0,
      current: 'Building the plan overview',
    },
    branchPullRequest: undefined,
    working: true,
  })!;
  return (
    <FlowSession
      messages={[
        {
          from: 'agent',
          text: 'Here are the three mockups. Mark each one and start the build when you are ready.',
        },
        { from: 'user', text: 'Implement plan' },
        {
          from: 'agent',
          text: 'I am building the rest of the plan; the discarded phone spec is not built.',
        },
      ]}
      progress={progress}
    />
  );
}
