import { PhoneSession, UnfoldedProgress, checks, pullRequest } from './parts';

/** CI of the pushed head still runs while the next commit is under review. */
export default function ReviewBesideCI() {
  return (
    <PhoneSession
      messages={[
        {
          from: 'agent',
          text: 'Pull request #42 is open. I am fixing two small review notes right away.',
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
                pipeline: 'running',
                mergeable: null,
                checks: checks(5, 41),
              },
            ],
          }}
        />
      }
    />
  );
}
