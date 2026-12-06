// The server's machine at a glance, last on Home. Observed: a
// data disk filled over two weeks with nothing on screen until the server
// stopped; the reading here is what shows it coming.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { VerityApiError, type HostResources as Resources } from '@verity/mobile';

const mockGetHostResources = jest.fn<Promise<Resources>, []>();
jest.mock('../lib/client', () => ({
  createVerityClient: () => ({ getHostResources: mockGetHostResources }),
}));

import { HISTORY_SLOTS, HostResources } from '../components/home/HostResources';

const GiB = 1024 ** 3;
const reading = (overrides: Partial<Resources> = {}): Resources => ({
  observedAt: '2026-11-27T15:00:00.000Z',
  cpu: { percent: 12, cores: 4 },
  memory: { usedBytes: 2.2 * GiB, totalBytes: 7.7 * GiB },
  disk: { usedBytes: 419 * GiB, totalBytes: 465 * GiB },
  ...overrides,
});

it('shows CPU, memory and disk with their sizes', async () => {
  await render(<HostResources load={() => Promise.resolve(reading())} />);
  // Collapsed: one row with the three figures.
  expect(await screen.findByTestId('host-figures')).toBeOnTheScreen();
  expect(
    screen.getByLabelText('Server, CPU 12 percent, RAM 29 percent, Disk 90 percent'),
  ).toBeOnTheScreen();
  expect(screen.queryByTestId('host-cpu')).not.toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Server'));
  expect(screen.queryByTestId('host-figures')).not.toBeOnTheScreen();
  expect(screen.getByText('CPU · 4 cores')).toBeOnTheScreen();
  expect(screen.getByText('RAM · 2.2 / 7.7 GB')).toBeOnTheScreen();
  expect(screen.getByText('Disk · 419.0 / 465.0 GB')).toBeOnTheScreen();
  expect(screen.getByText('12%')).toBeOnTheScreen();
  expect(screen.getByText('29%')).toBeOnTheScreen();
  expect(screen.getByText('90%')).toBeOnTheScreen();
  // The disk grows over days: one fill bar, not a strip of minutes.
  expect(screen.getByTestId('host-disk-fill')).toBeOnTheScreen();
  expect(screen.queryByTestId('host-disk-history')).not.toBeOnTheScreen();
});

it('leaves out what the server cannot measure', async () => {
  await render(
    <HostResources
      load={() => Promise.resolve(reading({ cpu: { percent: null, cores: 4 }, disk: null }))}
    />,
  );
  await fireEvent.press(await screen.findByText('Server'));
  expect(screen.getByText('CPU · 4 cores')).toBeOnTheScreen();
  expect(screen.getByText('–')).toBeOnTheScreen();
  expect(screen.queryByTestId('host-disk')).not.toBeOnTheScreen();
});

// The strips are the point of the CPU and memory meters: each reading must add
// a bar, and the strip must stop at its slots rather than grow off the card.
it('collects one bar per reading and keeps only the last slots', async () => {
  jest.useFakeTimers();
  try {
    let n = 0;
    const load = jest.fn(() => Promise.resolve(reading({ cpu: { percent: ++n, cores: 4 } })));
    await render(<HostResources load={load} intervalMs={1000} />);
    const filled = () => screen.queryAllByTestId('host-cpu-bar').length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2500);
    });
    // Collected while collapsed, shown once opened.
    await fireEvent.press(screen.getByText('Server'));
    expect(filled()).toBe(3);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000 * (HISTORY_SLOTS + 5));
    });
    expect(filled()).toBe(HISTORY_SLOTS);
  } finally {
    jest.useRealTimers();
  }
});

// A member who is not an administrator is refused; asking every 10 seconds for
// a screen they will never see would only cost battery.
it('shows nothing and stops asking when the server refuses', async () => {
  jest.useFakeTimers();
  try {
    const load = jest.fn(() =>
      Promise.reject(new VerityApiError(403, 'Administrator access required')),
    );
    await render(<HostResources load={load} intervalMs={1000} />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText('Server')).not.toBeOnTheScreen();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('keeps the last reading through a failed refresh and keeps refreshing', async () => {
  jest.useFakeTimers();
  try {
    const load = jest
      .fn<Promise<Resources>, []>()
      .mockResolvedValueOnce(reading())
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(reading({ cpu: { percent: 55, cores: 4 } }));
    await render(<HostResources load={load} intervalMs={1000} />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText('12%')).toBeOnTheScreen();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText('55%')).toBeOnTheScreen();
  } finally {
    jest.useRealTimers();
  }
});

// A default loader created per render restarted the polling effect after each
// reading, so the 15-second refresh became back-to-back requests.
it('asks the active server once per interval with the default loader', async () => {
  jest.useFakeTimers();
  try {
    mockGetHostResources.mockReset().mockResolvedValue(reading());
    await render(<HostResources intervalMs={1000} />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2500);
    });
    expect(screen.getByText('12%')).toBeOnTheScreen();
    expect(mockGetHostResources).toHaveBeenCalledTimes(3);
  } finally {
    jest.useRealTimers();
  }
});

// A server still starting up, or a dropped connection, must not end the
// display for the rest of the visit; only a refusal does.
it('retries a failure before the first reading', async () => {
  jest.useFakeTimers();
  try {
    const load = jest
      .fn<Promise<Resources>, []>()
      .mockRejectedValueOnce(new VerityApiError(503, 'Starting'))
      .mockResolvedValue(reading());
    await render(<HostResources load={load} intervalMs={1000} />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1100);
    });
    expect(screen.getByText('12%')).toBeOnTheScreen();
  } finally {
    jest.useRealTimers();
  }
});

// Administrator rights can be withdrawn while the screen is open; the last
// figures must not stay up, refreshed by nothing.
it('drops the reading and stops when a later refresh is refused', async () => {
  jest.useFakeTimers();
  try {
    const load = jest
      .fn<Promise<Resources>, []>()
      .mockResolvedValueOnce(reading())
      .mockRejectedValue(new VerityApiError(403, 'Administrator access required'));
    await render(<HostResources load={load} intervalMs={1000} />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText('Server')).not.toBeOnTheScreen();
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

// Home hands the widget a new loader when it switches servers; the old
// machine's figures must not stay up or share a strip with the new one.
it('starts over when the loader changes', async () => {
  const first = () => Promise.resolve(reading({ cpu: { percent: 70, cores: 4 } }));
  const view = await render(<HostResources load={first} intervalMs={60_000} />);
  await fireEvent.press(await screen.findByText('Server'));
  expect(screen.getByText('70%')).toBeOnTheScreen();
  let answer: (value: Resources) => void = () => undefined;
  const second = () =>
    new Promise<Resources>((resolve) => {
      answer = resolve;
    });
  await view.rerender(<HostResources load={second} intervalMs={60_000} />);
  expect(screen.queryByText('70%')).not.toBeOnTheScreen();
  await act(async () => answer(reading({ cpu: { percent: 20, cores: 4 } })));
  expect(screen.getByText('20%')).toBeOnTheScreen();
  expect(screen.getAllByTestId('host-cpu-bar')).toHaveLength(1);
});
