import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  openFailureAlert,
  RunningServerCard,
  runningServerHints,
} from '../components/project/RunningServerCard';

jest.mock('../lib/sessionSwitchTiming', () => ({ beginClientActivity: () => () => undefined }));

const server = {
  port: 3033,
  reachable: true,
  pid: 1,
  name: 'Curtis Demo',
  command: 'node server.mjs',
  workdir: '.',
};

it('loads a saved dismissal before showing hints on a cold mount', async () => {
  await AsyncStorage.setItem(
    'verity.dismissedRunningServerHints.v1',
    JSON.stringify([JSON.stringify(['saved-session', [3033, 1]])]),
  );
  const onOpen = jest.fn();
  const onShare = jest.fn();
  await render(
    <>
      <RunningServerCard
        sessionId="saved-session"
        server={server}
        opening={false}
        disabled={false}
        onOpen={onOpen}
        onShare={onShare}
      />
      <RunningServerCard
        sessionId="other-session"
        server={{ ...server, name: 'Other server' }}
        opening={false}
        disabled={false}
        onOpen={onOpen}
        onShare={onShare}
      />
    </>,
  );
  expect(await screen.findByText('Other server', { exact: false })).toBeTruthy();
  expect(screen.queryByText('Curtis Demo', { exact: false })).toBeNull();
});

// A bare port number in the title meant nothing to anyone who had not started
// the server; the card has to say what is running and that it is up.
it('names the server and its state instead of its port', async () => {
  const onOpen = jest.fn();
  const onShare = jest.fn();
  await render(
    <RunningServerCard
      sessionId="session-1"
      server={server}
      opening={false}
      disabled={false}
      onOpen={onOpen}
      onShare={onShare}
    />,
  );
  expect(await screen.findByText(/Server running/)).toBeTruthy();
  expect(screen.queryByText(/3033/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Open Curtis Demo on your network' }));
  await fireEvent.press(
    screen.getByRole('button', { name: 'Share Curtis Demo over the internet' }),
  );
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onShare).toHaveBeenCalledTimes(1);
});

// Core's "nothing listens on that port" is accurate but tells the operator
// neither what happened nor what to do.
it('turns a vanished listener into a stopped-server message', () => {
  expect(openFailureAlert('Curtis Demo', 'nothing in this session listens on that port')).toEqual({
    title: 'Server is not running',
    body: 'Curtis Demo stopped. Ask the agent to start it again.',
  });
  expect(openFailureAlert('Curtis Demo', 'boom')).toEqual({
    title: 'Could not open preview',
    body: 'boom',
  });
});

it('shows the managed recipe and never announces its internal port to screen readers', async () => {
  await render(
    <RunningServerCard
      sessionId="session-1"
      server={{ ...server, port: 41000, managedInstanceId: 'instance-1' }}
      managed={{
        id: 'entry-1',
        name: server.name,
        command: server.command,
        workdir: '.',
        secretBindings: [],
        approved: false,
        instance: null,
        elsewhere: [],
      }}
      opening={false}
      disabled={false}
      onOpen={jest.fn()}
      onShare={jest.fn()}
    />,
  );
  expect(await screen.findByText(server.command)).toBeTruthy();
  expect(screen.getByLabelText('Curtis Demo is running')).toBeTruthy();
  expect(screen.queryByLabelText(/41000/)).toBeNull();
});

// Polling the same listener must not bring back a hint the user ignored.
it('dismisses only the hint and keeps it hidden when the listener refreshes or the session reopens', async () => {
  const onOpen = jest.fn();
  const onShare = jest.fn();
  const card = (pid: number) => (
    <RunningServerCard
      sessionId="session-1"
      server={{ ...server, pid, managedInstanceId: 'instance-1' }}
      opening={false}
      disabled={false}
      onOpen={onOpen}
      onShare={onShare}
    />
  );
  const { rerender, unmount } = await render(card(1));
  await fireEvent.press(
    await screen.findByRole('button', { name: 'Dismiss the running server hint for Curtis Demo' }),
  );
  expect(screen.queryByText(/Server running/)).toBeNull();
  await rerender(card(1));
  expect(screen.queryByText(/Server running/)).toBeNull();
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(
    'verity.dismissedRunningServerHints.v1',
    expect.stringContaining(JSON.stringify(JSON.stringify(['session-1', 'instance-1']))),
  );
  await unmount();
  const reopened = await render(card(1));
  expect(screen.queryByText(/Server running/)).toBeNull();
  await reopened.rerender(card(2));
  expect(screen.queryByText(/Server running/)).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
  expect(onShare).not.toHaveBeenCalled();
});

it('shows only one hint for the ports of a managed instance and preserves distinct instances', () => {
  const first = { ...server, managedInstanceId: 'instance-1' };
  const duplicate = { ...first, port: 3034 };
  const separate = { ...first, port: 3035, managedInstanceId: 'instance-2' };
  expect(runningServerHints([first, duplicate, separate], new Map())).toEqual([first, separate]);
});
