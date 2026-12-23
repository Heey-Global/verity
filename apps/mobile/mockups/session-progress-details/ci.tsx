import { PhoneSession, UnfoldedProgress, checks, pullRequest } from './parts';

/** Tapped on CI after a check failed on the pull request. */
export default function FailedCI() {
  return (
    <PhoneSession
      messages={[
        { from: 'agent', text: 'I opened pull request #42 with the date filter and its tests.' },
      ]}
      bar={
        <UnfoldedProgress
          open="ci"
          input={{
            planning: 'implemented',
            branch: 'feat/export-date-filter',
            branchPullRequest: 42,
            pullRequests: [
              { ...pullRequest, pipeline: 'failure', mergeable: false, checks: checks(3, 3, 1) },
            ],
          }}
        />
      }
    />
  );
}
