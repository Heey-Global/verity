import { fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';

import { SessionHeaderTitle } from './SessionHeaderTitle';

const base = {
  title: 'Fix payment retries',
  projectName: 'Northwind Shop' as string | null,
  hint: null as string | null,
  branchLabel: 'fix/payment-retry-backoff',
  onOpenBranches: () => undefined,
  issue: null,
};

describe('SessionHeaderTitle', () => {
  it('names the project in the context line next to the branch', () => {
    const onOpenBranches = jest.fn();
    render(<SessionHeaderTitle {...base} onOpenBranches={onOpenBranches} />);
    expect(screen.getByRole('header')).toHaveTextContent('Fix payment retries');
    expect(screen.getByLabelText('Project Northwind Shop')).toHaveTextContent('Northwind Shop');
    // The project name is context, not a second target beside the branch glyph.
    expect(screen.queryByRole('button', { name: /Northwind Shop/ })).toBeNull();
    fireEvent.press(
      screen.getByRole('button', {
        name: 'Current branch fix/payment-retry-backoff. Tap to switch branch.',
      }),
    );
    expect(onOpenBranches).toHaveBeenCalledTimes(1);
  });

  it('keeps the branch line for a session outside a project', () => {
    render(<SessionHeaderTitle {...base} projectName={null} />);
    expect(screen.queryByLabelText(/^Project /)).toBeNull();
    expect(screen.getByRole('button', { name: /^Current branch / })).toBeTruthy();
  });

  it('swaps the whole context line for an action hint', () => {
    render(<SessionHeaderTitle {...base} hint="Preview" />);
    expect(screen.getByText('Preview')).toBeTruthy();
    expect(screen.queryByLabelText('Project Northwind Shop')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Current branch / })).toBeNull();
  });

  it('opens a known issue on its code host and leaves an unknown one plain', () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const url = 'https://github.com/northwind/shop/issues/214';
    const { rerender } = render(
      <SessionHeaderTitle {...base} issue={{ number: 214, url, hostName: 'GitHub' }} />,
    );
    fireEvent.press(screen.getByRole('link', { name: 'Issue 214. Tap to open on GitHub.' }));
    expect(open).toHaveBeenCalledWith(url);

    rerender(
      <SessionHeaderTitle {...base} issue={{ number: 214, url: null, hostName: 'GitHub' }} />,
    );
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByLabelText('Issue 214')).toHaveTextContent('#214');
    open.mockRestore();
  });
});
