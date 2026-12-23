import { currentProgressPhase, sessionProgress } from '@verity/mobile';
import type { BranchPullRequest } from '../../hooks/useBranches';
import { PhoneSession, UnfoldedProgress, checks, pullRequest } from './parts';

const released: BranchPullRequest = {
  ...pullRequest,
  phase: 'merged',
  pipeline: 'success',
  checks: checks(4, 4),
};
const input = { pullRequests: [released], branchPullRequest: 42, planning: 'implemented' as const };

/** Opened with the chevron after the release: the current step is selected. */
export default function Released() {
  const view = sessionProgress({
    ...input,
    planWaiting: false,
    mockups: undefined,
    todo: null,
    working: false,
  });
  return (
    <PhoneSession
      messages={[
        { from: 'agent', text: 'Pull request #42 is merged and the release workflows passed.' },
      ]}
      bar={
        <UnfoldedProgress
          open={view ? currentProgressPhase(view.phases) : undefined}
          input={input}
        />
      }
    />
  );
}
