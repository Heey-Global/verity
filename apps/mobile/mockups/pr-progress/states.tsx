import { sessionProgress, sessionProgressDetails } from '@verity/mobile';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { SessionProgress } from '../../components/session/SessionProgress';
import type { BranchPullRequest } from '../../hooks/useBranches';

const pullRequest: BranchPullRequest = {
  number: 42,
  title: 'Update session progress',
  url: 'https://github.com/example/app/pull/42',
  phase: 'open',
  pipeline: 'running',
  mergeable: null,
  checks: { total: 3, completed: 2, successful: 2, failed: 0, pending: 1 },
  repository: { id: 'app', name: 'app', repo: 'app', owner: 'example', isDefault: true },
};
const examples: BranchPullRequest[] = [
  pullRequest,
  {
    ...pullRequest,
    pipeline: 'success',
    mergeable: true,
    checks: { total: 3, completed: 3, successful: 3, failed: 0, pending: 0 },
  },
  {
    ...pullRequest,
    pipeline: 'failure',
    mergeable: false,
    checks: { total: 3, completed: 3, successful: 2, failed: 1, pending: 0 },
  },
];

export default function PullRequestProgressMockup() {
  const { theme } = useUnistyles();
  return (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: theme.colors.background,
      }}
    >
      <View
        style={{ width: '100%', maxWidth: 450, padding: theme.spacing.md, gap: theme.spacing.lg }}
      >
        {examples.map((pr) => {
          const input = {
            pullRequests: [pr],
            planning: 'implemented' as const,
            planWaiting: false,
            mockups: undefined,
            todo: null,
            working: false,
            branchPullRequest: pr.number,
          };
          const view = sessionProgress(input);
          return view ? (
            <SessionProgress
              key={pr.pipeline}
              view={view}
              details={sessionProgressDetails(input, view)}
              confirmHint={async () => true}
              onMerge={async () => ({ ok: true })}
              onRefresh={() => undefined}
              onDismiss={() => undefined}
              onReviewMockups={() => undefined}
              onFix={async () => true}
              codeHost={undefined}
            />
          ) : null;
        })}
      </View>
    </View>
  );
}
