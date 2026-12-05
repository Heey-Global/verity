import { fireEvent, render, screen } from '@testing-library/react-native';
import { Linking, Pressable } from 'react-native';

import { SessionIssueRef } from '../components/SessionIssueRef';

describe('SessionIssueRef', () => {
  it('opens the issue named by the branch without opening the session row', async () => {
    const openRow = jest.fn();
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await render(
      <Pressable onPress={openRow} accessibilityLabel="Open session">
        <SessionIssueRef
          session={{ branch: 'feat/1198-brokered-forwarding' }}
          repo={{ owner: 'acme', repo: 'verity' }}
        />
      </Pressable>,
    );

    expect(screen.getByText('#1198')).toBeTruthy();
    const stopPropagation = jest.fn();
    await fireEvent.press(screen.getByLabelText('Issue 1198. Open on GitHub.'), {
      stopPropagation,
    });

    // Without it, the tap on web bubbles into the row's link and opens the session.
    expect(stopPropagation).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith('https://github.com/acme/verity/issues/1198');
    expect(openRow).not.toHaveBeenCalled();
  });

  it('opens a Forgejo issue on its own instance', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await render(
      <SessionIssueRef
        session={{ branch: 'feat/122-preview' }}
        repo={{
          owner: 'team',
          repo: 'website',
          host: { provider: 'forgejo', baseUrl: 'https://git.example.org' },
        }}
      />,
    );
    await fireEvent.press(screen.getByLabelText('Issue 122. Open on Forgejo.'), {
      stopPropagation: jest.fn(),
    });
    expect(open).toHaveBeenCalledWith('https://git.example.org/team/website/issues/122');
  });

  it('stays plain text when the repo is unknown, so no broken link is offered', async () => {
    await render(<SessionIssueRef session={{ branch: 'fix/42-keyboard-gap' }} repo={undefined} />);

    expect(screen.getByText('#42')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders nothing for a branch without an issue number', async () => {
    await render(
      <SessionIssueRef
        session={{ branch: 'agent/d0626bd8' }}
        repo={{ owner: 'acme', repo: 'verity' }}
      />,
    );

    // The Jest render wrapper mounts a single GestureHandlerRootView.
    expect(screen.container.children).toEqual([expect.objectContaining({ children: [] })]);
  });

  it("shows the server's issue over the branch's: none once unlinked or closed", async () => {
    await render(
      <SessionIssueRef
        session={{ branch: 'fix/123-login', issue: null }}
        repo={{ owner: 'acme', repo: 'verity' }}
      />,
    );
    expect(screen.container.children).toEqual([expect.objectContaining({ children: [] })]);
  });

  it('links a hand-picked issue to its own repository', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await render(
      <SessionIssueRef
        session={{
          branch: 'fix/123-login',
          issue: { number: 128, source: 'chosen', kind: 'github', owner: 'acme', repo: 'api' },
        }}
        repo={{ owner: 'acme', repo: 'verity' }}
      />,
    );
    expect(screen.queryByText('#123')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Issue 128. Open on GitHub.'), {
      stopPropagation: jest.fn(),
    });
    expect(open).toHaveBeenCalledWith('https://github.com/acme/api/issues/128');
  });

  it('shows no issue of a branch the session has since left', async () => {
    await render(
      <SessionIssueRef
        session={{ branch: 'fix/131-help', issue: { number: 123, source: 'branch' } }}
        repo={{ owner: 'acme', repo: 'verity' }}
      />,
    );
    expect(screen.container.children).toEqual([expect.objectContaining({ children: [] })]);
  });
});
