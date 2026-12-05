import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { RepositoryIssues, SessionIssue, VerityClient } from '@verity/mobile';

import { SessionHeaderTitle } from './SessionHeaderTitle';
import { linkableIssues, useSessionIssueLink } from './SessionIssueLink';

const repositories: RepositoryIssues[] = [
  {
    id: 'default:p',
    name: 'northwind/app',
    kind: 'github',
    owner: 'northwind',
    repo: 'app',
    isDefault: true,
    status: 'ok',
    viewerLogin: null,
    issues: [
      { number: 123, title: 'Fix sign-in redirect', url: 'u', labels: [], assignees: [] },
      { number: 131, title: 'Update sign-in help text', url: 'u', labels: [], assignees: [] },
    ],
  },
  {
    id: 'r-api',
    name: 'api',
    kind: 'github',
    owner: 'northwind',
    repo: 'api',
    isDefault: false,
    status: 'ok',
    viewerLogin: null,
    issues: [
      { number: 128, title: 'Handle expired refresh tokens', url: 'u', labels: [], assignees: [] },
    ],
  },
  // Neither can be linked by hand: one is not GitHub, the other did not answer.
  {
    id: 'r-forge',
    name: 'docs',
    kind: 'forgejo',
    owner: 'northwind',
    repo: 'docs',
    isDefault: false,
    status: 'ok',
    viewerLogin: null,
    issues: [{ number: 5, title: 'Forgejo issue', url: 'u', labels: [], assignees: [] }],
  },
  {
    id: 'r-down',
    name: 'web',
    kind: 'github',
    owner: 'northwind',
    repo: 'web',
    isDefault: false,
    status: 'unavailable',
  },
];

const branchIssue: SessionIssue = {
  number: 123,
  source: 'branch',
  repositoryId: 'default:p',
  kind: 'github',
  owner: 'northwind',
  repo: 'app',
};

async function harness({
  issue,
  editable = true,
  codeHost,
}: {
  issue: SessionIssue | null | undefined;
  editable?: boolean;
  codeHost?: { provider: 'forgejo'; baseUrl: string };
}) {
  const client = {
    setSessionIssueLink: jest.fn(
      async (_id: string, change: { action: string; repositoryId?: string; number?: number }) =>
        change.action === 'remove'
          ? null
          : ({
              number: change.number!,
              source: 'chosen',
              repositoryId: change.repositoryId!,
              kind: 'github',
              owner: 'northwind',
              repo: change.repositoryId === 'r-api' ? 'api' : 'app',
            } satisfies SessionIssue),
    ),
    listProjectIssues: jest.fn(async () => repositories),
  };
  const refresh = jest.fn();
  const link: { current?: ReturnType<typeof useSessionIssueLink> } = {};
  function Screen({ listed }: { listed: SessionIssue | null | undefined }) {
    const value = useSessionIssueLink({
      client: client as unknown as VerityClient,
      sessionId: 's',
      projectId: 'p',
      branch: 'fix/123-login',
      branches: { issue: listed, owner: 'northwind', repo: 'app', codeHost, refresh },
      editable,
    });
    link.current = value;
    return (
      <>
        <SessionHeaderTitle
          title="Fix sign-in redirect"
          projectName="Northwind"
          hint={null}
          branchLabel="fix/123-login"
          onOpenBranches={() => undefined}
          issue={value.issue}
          {...(value.onAddIssue ? { onAddIssue: value.onAddIssue } : {})}
        />
        {value.overlays}
      </>
    );
  }
  const view = await render(<Screen listed={issue} />);
  const relist = async (listed: SessionIssue | null | undefined) =>
    await view.rerender(<Screen listed={listed} />);
  const openMenu = async () =>
    await act(() => link.current?.issue?.onPress?.({ x: 100, y: 40, width: 40, height: 20 }));
  return { client, refresh, openMenu, link, relist };
}

describe('linkableIssues', () => {
  it('offers the open issues of GitHub repositories that answered', () => {
    expect(linkableIssues(repositories).map((option) => option.key)).toEqual([
      'default:p#123',
      'default:p#131',
      'r-api#128',
    ]);
  });
});

describe('useSessionIssueLink', () => {
  it('keeps the chip as it was for an older server: read off the branch, opening the issue', async () => {
    const { link } = await harness({ issue: undefined });
    expect(screen.getByRole('link', { name: 'Issue 123. Tap to open on GitHub.' })).toBeTruthy();
    expect(link.current?.issue?.onPress).toBeUndefined();
    expect(link.current?.onAddIssue).toBeUndefined();
  });

  it('leaves the link alone for someone who may only read the session', async () => {
    const { link } = await harness({ issue: null, editable: false });
    expect(screen.queryByRole('button', { name: 'Link an issue' })).toBeNull();
    expect(link.current?.onAddIssue).toBeUndefined();
  });

  it('removes the link from the chip menu', async () => {
    const { client, refresh, openMenu } = await harness({ issue: branchIssue });
    expect(screen.getByRole('button', { name: 'Issue 123. Tap for issue actions.' })).toBeTruthy();
    await openMenu();
    expect(screen.getByText('Open on GitHub')).toBeTruthy();
    expect(screen.getByText('Choose another issue')).toBeTruthy();
    await fireEvent.press(screen.getByText('Remove issue link'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link an issue' })).toBeTruthy());
    expect(client.setSessionIssueLink).toHaveBeenCalledWith('s', { action: 'remove' });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByText('#123')).toBeNull();
  });

  it('links an issue of another repository from the picker', async () => {
    const { client } = await harness({ issue: null });
    await fireEvent.press(screen.getByRole('button', { name: 'Link an issue' }));
    expect(await screen.findByText('Handle expired refresh tokens')).toBeTruthy();
    expect(screen.getByText('northwind/api · #128')).toBeTruthy();
    expect(screen.queryByText('Forgejo issue')).toBeNull();

    await fireEvent.changeText(screen.getByLabelText('Search open issues'), 'refresh');
    expect(screen.queryByText('Update sign-in help text')).toBeNull();
    await fireEvent.press(
      screen.getByRole('radio', {
        name: 'Handle expired refresh tokens, northwind/api · #128',
      }),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Link issue' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Issue 128. Tap for issue actions.' }),
      ).toBeTruthy(),
    );
    expect(client.setSessionIssueLink).toHaveBeenCalledWith('s', {
      action: 'choose',
      repositoryId: 'r-api',
      number: 128,
    });
    expect(screen.queryByText('Choose an issue')).toBeNull();
  });

  it('keeps the picker open with the reason when linking fails', async () => {
    const { client, openMenu } = await harness({ issue: branchIssue });
    client.setSessionIssueLink.mockRejectedValueOnce(new Error('issue #131 is closed'));
    await openMenu();
    await fireEvent.press(screen.getByText('Choose another issue'));
    await fireEvent.press(await screen.findByRole('radio', { name: /^Update sign-in help text/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Link issue' }));
    expect(await screen.findByText('issue #131 is closed')).toBeTruthy();
    expect(screen.getByText('Choose an issue')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Issue 123. Tap for issue actions.' })).toBeTruthy();
  });

  it('keeps a Forgejo project to the issue its branch names', async () => {
    const { link } = await harness({
      issue: null,
      codeHost: { provider: 'forgejo', baseUrl: 'https://git.example.org' },
    });
    expect(link.current?.onAddIssue).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Link an issue' })).toBeNull();
  });

  it('follows the list again once it moved on, also back to the issue that was removed', async () => {
    const { openMenu, relist } = await harness({ issue: branchIssue });
    await openMenu();
    await fireEvent.press(screen.getByText('Remove issue link'));
    await waitFor(() => expect(screen.queryByText('#123')).toBeNull());
    // The list catches up with the removal, then another device links #123 again.
    await relist(null);
    await relist(branchIssue);
    expect(screen.getByRole('button', { name: 'Issue 123. Tap for issue actions.' })).toBeTruthy();
  });
});
