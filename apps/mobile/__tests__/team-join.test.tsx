// The invited person's side: opening a join link, accepting and waiting for
// the join to be confirmed (ADR 0023 §7).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({}),
}));
const mockPaste = jest.fn();
jest.mock('expo-clipboard', () => ({ getStringAsync: () => mockPaste() }));

jest.mock('../lib/teamJoinState', () => ({ loadTeamJoinProgress: jest.fn(async () => null) }));
let mockScan: ((event: { data: string }) => void) | undefined;
const mockPermission = { current: { granted: true } };
const mockRequestPermission = jest.fn(async () => mockPermission.current);
jest.mock('expo-camera', () => {
  const { View } = jest.requireActual('react-native');
  return {
    CameraView: (props: { onBarcodeScanned: (event: { data: string }) => void }) => {
      mockScan = props.onBarcodeScanned;
      return <View testID="camera" />;
    },
    useCameraPermissions: () => [mockPermission.current, mockRequestPermission],
  };
});

import { joinRedirect } from '../app/+native-intent';
import { JoinView } from '../app/onboarding/join';
import { TeamJoinError } from '../lib/teamJoin';
import { parseTeamJoinLink, type TeamJoinLink } from '../lib/teamInvitationLink';
import { loadTeamJoinProgress } from '../lib/teamJoinState';

// A valid link from the team contract's own fixtures, still valid today.
const fixture = (
  JSON.parse(
    readFileSync(
      join(__dirname, '../../../scripts/team-control-contract/wire-fixtures.json'),
      'utf8',
    ),
  ) as Array<{ schema: string; valid: boolean; name: string; value: Record<string, unknown> }>
).find((entry) => entry.schema === 'invitationLink' && entry.valid && 'display' in entry.value)!;
const encode = (value: Record<string, unknown>) =>
  `https://verity.build/join#${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
const valid = encode({ ...fixture.value, expiresAt: Date.now() + 86_400_000 });
const expired = encode({ ...fixture.value, expiresAt: Date.now() - 1 });

const views = async (overrides: Partial<Parameters<typeof JoinView>[0]> = {}) => {
  const props = {
    onClose: jest.fn(),
    onJoined: jest.fn(),
    join: jest.fn().mockResolvedValue({ projectId: 'p1' }),
    resume: jest.fn().mockResolvedValue({ projectId: 'p1' }),
    ...overrides,
  };
  await render(<JoinView {...props} />);
  return props;
};

it('waits for safe completion before offering the personal-account setup', async () => {
  let finish!: (value: { projectId: string }) => void;
  const join = jest.fn(
    () =>
      new Promise<{ projectId: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const props = await views({ initialLink: valid, join });
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena');
  await fireEvent.press(screen.getByLabelText('Join project'));
  await waitFor(() =>
    expect(join).toHaveBeenCalledWith(
      expect.objectContaining({ invitationId: fixture.value.invitationId }),
      'Lena',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ),
  );
  expect(screen.getByText('Saving device access')).toBeOnTheScreen();
  expect(props.onJoined).not.toHaveBeenCalled();
  await act(async () => finish({ projectId: 'p1' }));
  expect(screen.getByText('Membership confirmed')).toBeOnTheScreen();
  // The AI account is the next step, not a fault: it explains why and that an
  // existing subscription works, without the red needs-setup notice.
  expect(screen.getByText('Use the subscription you already have')).toBeOnTheScreen();
  // OpenCode is the one provider that does take an API key.
  expect(screen.getByText(/OpenCode uses your own provider and API key/)).toBeOnTheScreen();
  expect(screen.queryByText('Connect your own AI account')).toBeNull();
  expect(props.onJoined).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('Set up my AI account'));
  expect(props.onJoined).toHaveBeenCalledTimes(1);
});

it('aborts work when leaving without reporting success', async () => {
  let signal!: AbortSignal;
  const props = await views({
    initialLink: valid,
    join: jest.fn((_link, _name, options) => {
      signal = options!.signal!;
      return new Promise(() => undefined);
    }),
  });
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena');
  await fireEvent.press(screen.getByLabelText('Join project'));
  await fireEvent.press(await screen.findByLabelText('Leave for now'));
  expect(signal.aborted).toBe(true);
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(props.onJoined).not.toHaveBeenCalled();
});

afterEach(() => {
  jest.useRealTimers();
});

it('shows an expired invitation instead of offering to join', async () => {
  const props = await views({ initialLink: expired });
  expect(screen.getByText('This invitation has expired')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Join project')).not.toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Close'));
  expect(props.onClose).toHaveBeenCalled();
});

it('shows a used or revoked invitation as unusable', async () => {
  await views({
    initialLink: valid,
    join: jest.fn().mockRejectedValue(new TeamJoinError('unavailable', 'gone')),
  });
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena');
  await fireEvent.press(screen.getByLabelText('Join project'));
  expect(await screen.findByText('This invitation can no longer be used')).toBeOnTheScreen();
  expect(screen.getByText('Ask Holger Teske for a new one.')).toBeOnTheScreen();
});

it('takes a pasted link and refuses one that is not an invitation', async () => {
  mockPaste.mockResolvedValue('https://example.com/not-an-invite');
  await views();
  await fireEvent.press(screen.getByLabelText('Paste'));
  await waitFor(() =>
    expect(screen.getByLabelText('Invitation link').props.value).toBe(
      'https://example.com/not-an-invite',
    ),
  );
  await fireEvent.press(screen.getByLabelText('Continue'));
  expect(screen.getByText('This is not a Verity invitation link.')).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText('Invitation link'), valid);
  await fireEvent.press(screen.getByLabelText('Continue'));
  expect(screen.getByText(/Holger Teske invites you to/)).toBeOnTheScreen();
});

describe('scanning an invitation', () => {
  beforeEach(() => {
    mockScan = undefined;
    mockPermission.current = { granted: true };
    mockRequestPermission.mockClear();
  });

  it('opens the invitation from a scanned code once, however often the camera reports it', async () => {
    await views();
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    expect(await screen.findByTestId('camera')).toBeOnTheScreen();
    await act(() => {
      mockScan?.({ data: valid });
      mockScan?.({ data: 'https://example.com/not-an-invite' });
    });
    expect(screen.getByText(/Holger Teske invites you to/)).toBeOnTheScreen();
    expect(screen.queryByTestId('camera')).toBeNull();
  });

  it('refuses a code that is not an invitation and lets the person scan again', async () => {
    await views();
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => mockScan?.({ data: 'verity-pair://payload' }));
    expect(screen.getByText('This is not a Verity invitation link.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => mockScan?.({ data: valid }));
    expect(screen.getByText(/Holger Teske invites you to/)).toBeOnTheScreen();
  });

  it('shows an expired scanned invitation as expired', async () => {
    await views();
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => mockScan?.({ data: expired }));
    expect(screen.getByText('This invitation has expired')).toBeOnTheScreen();
  });

  it.each([false, true])(
    'lets a late camera answer (granted: %s) change nothing once saved progress took over',
    async (granted) => {
      let found!: (progress: { link: TeamJoinLink }) => void;
      jest
        .mocked(loadTeamJoinProgress)
        .mockImplementationOnce(() => new Promise((resolve) => (found = resolve as typeof found)));
      let answer!: (permission: { granted: boolean }) => void;
      mockPermission.current = { granted: false };
      mockRequestPermission.mockImplementationOnce(
        () => new Promise((resolve) => (answer = resolve)),
      );
      await views();
      await fireEvent.press(screen.getByLabelText('Scan QR code'));
      await act(async () => found({ link: parseTeamJoinLink(valid) }));
      expect(screen.getByText('Continue joining')).toBeOnTheScreen();
      await act(async () => answer({ granted }));
      expect(screen.getByText('Continue joining')).toBeOnTheScreen();
      expect(screen.queryByText(/Allow camera access/)).toBeNull();
      expect(screen.queryByTestId('camera')).toBeNull();
    },
  );

  it('keeps pasting available when camera access is refused', async () => {
    mockPermission.current = { granted: false };
    await views();
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    expect(
      await screen.findByText(
        'Allow camera access in Settings to scan an invitation, or paste the link.',
      ),
    ).toBeOnTheScreen();
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('camera')).toBeNull();
    expect(screen.getByLabelText('Paste')).toBeOnTheScreen();
  });
});

describe('joinRedirect', () => {
  it('hands a join link with its fragment to the join screen', () => {
    const target = joinRedirect(valid)!;
    expect(target.startsWith('/onboarding/join?link=')).toBe(true);
    // The fragment is the invitation; losing it would open an empty screen.
    expect(decodeURIComponent(target.slice('/onboarding/join?link='.length))).toBe(valid);
  });

  it('leaves every other link to the router', () => {
    expect(joinRedirect('/session/abc')).toBeUndefined();
    expect(joinRedirect('https://verity.build/mcp/oauth/callback?code=1')).toBeUndefined();
    expect(joinRedirect(valid.replace('verity.build', 'evil.example'))).toBeUndefined();
  });
});

it('keeps an overlong name editable before starting enrollment', async () => {
  const props = await views({ initialLink: valid });
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'x'.repeat(81));
  expect(screen.getByText('Use 80 characters or fewer.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Join project')).toBeDisabled();
  expect(props.join).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena');
  await fireEvent.press(screen.getByLabelText('Join project'));
  await waitFor(() => expect(props.join).toHaveBeenCalled());
});

it('keeps formatting characters out of the request and lets the name be corrected', async () => {
  const props = await views({ initialLink: valid });
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena\u200b');
  expect(screen.getByLabelText('Join project')).toBeDisabled();
  expect(props.join).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena');
  await fireEvent.press(screen.getByLabelText('Join project'));
  await waitFor(() => expect(props.join).toHaveBeenCalled());
});

it('returns server name validation failures to the editable acceptance form', async () => {
  const join = jest
    .fn()
    .mockRejectedValueOnce(new TeamJoinError('name', 'Check your name.'))
    .mockResolvedValue({ projectId: 'p1' });
  await views({ initialLink: valid, join });
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Lena');
  await fireEvent.press(screen.getByLabelText('Join project'));
  await screen.findByText('Check your name.');
  await fireEvent.changeText(screen.getByLabelText('Your name in the team'), 'Sam');
  await fireEvent.press(screen.getByLabelText('Join project'));
  await waitFor(() =>
    expect(join).toHaveBeenLastCalledWith(expect.anything(), 'Sam', expect.anything()),
  );
});
