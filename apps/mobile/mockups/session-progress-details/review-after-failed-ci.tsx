import { PhoneSession, UnfoldedProgress, checks, pullRequest } from './parts';

/** CI failed on the pushed head and the commit that fixes it is under review. */
export default function ReviewAfterFailedCI() {
  return (
    <PhoneSession
      messages={[
        {
          from: 'agent',
          text: 'The check failed on an unused export. The fix is under review; I push it next.',
        },
      ]}
      bar={
        <UnfoldedProgress
          input={{
            planning: 'implemented',
            branch: 'feat/export-date-filter',
            branchPullRequest: 42,
            working: true,
            review: {
              state: 'running',
              round: 1,
              roundLimit: 3,
              findings: [],
              error: null,
              branch: 'feat/export-date-filter',
              headSha: 'c3d2f7a910',
            },
            pullRequests: [
              {
                ...pullRequest,
                headRef: 'feat/export-date-filter',
                pipeline: 'failure',
                checks: checks(41, 41, 1),
              },
            ],
          }}
        />
      }
    />
  );
}
