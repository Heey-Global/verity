import {
  forgeRefUrl,
  parseBranchIssue,
  providerName,
  type RepoIdentity,
  type SessionIssue,
} from '@verity/mobile';

/** The issue a session header or row shows. */
export interface ShownSessionIssue {
  number: number;
  /** The issue on its code host; null when its repository is unknown. */
  url: string | null;
  /** The code host's name, spoken when the issue opens there. */
  hostName: string;
  /** The server's answer; absent from an older server. */
  issue?: SessionIssue;
}

/**
 * The issue to show for a session (docs/session-issue-links.md). `issue` is
 * the server's answer: null for none, undefined from an older server, whose
 * session still shows the issue its branch names. `home` is the project's
 * default repository, where a branch issue lives.
 */
export function shownSessionIssue(
  issue: SessionIssue | null | undefined,
  branch: string | undefined,
  home: RepoIdentity | undefined,
): ShownSessionIssue | null {
  if (issue === null) return null;
  // The list named the issue of a branch the session has since left; until it
  // is read again, the issue of the new branch is not known to be linked.
  if (
    issue?.source === 'branch' &&
    branch !== undefined &&
    parseBranchIssue(branch) !== issue.number
  )
    return null;
  const number = issue?.number ?? parseBranchIssue(branch);
  if (number === null) return null;
  // A hand-picked issue may live in another of the project's repositories;
  // only GitHub ones can be picked, so its own owner and name locate it.
  const where: RepoIdentity =
    issue?.kind === 'github' && issue.owner && issue.repo
      ? { owner: issue.owner, repo: issue.repo }
      : (home ?? {});
  return {
    number,
    url: forgeRefUrl('issue', where, number),
    hostName: providerName(where.host?.provider ?? 'github'),
    ...(issue ? { issue } : {}),
  };
}
