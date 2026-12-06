import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { AppErrorBoundary } from '../components/AppErrorBoundary';
import { readLastCrash } from '../lib/lastCrash';

const mockFiles = new Map<string, string>();
const mockReload = jest.fn<Promise<void>, []>();

jest.mock('../lib/automaticUpdates', () => ({ restartIntoUpdate: () => mockReload() }));

jest.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents' },
  File: class {
    uri: string;
    constructor(dir: string, name: string) {
      this.uri = `${dir}/${name}`;
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    write(content: string) {
      mockFiles.set(this.uri, content);
    }
    textSync() {
      return mockFiles.get(this.uri) ?? '';
    }
  },
}));

let shouldThrow = true;
function CaseRow() {
  if (shouldThrow) throw new TypeError("Cannot read property 'stage' of undefined");
  return <Text>Case row</Text>;
}

beforeEach(() => {
  mockFiles.clear();
  mockReload.mockReset().mockResolvedValue(undefined);
  shouldThrow = true;
  // React logs every caught render error; the test expects one.
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

// Without a root boundary a render error reaches React Native's fatal handler
// and a release build aborts, as the TestFlight crash did, with no message left.
it('shows the error instead of letting it stop the app, and keeps it', async () => {
  await render(
    <AppErrorBoundary>
      <CaseRow />
    </AppErrorBoundary>,
  );

  expect(screen.getByText('Something went wrong')).toBeTruthy();
  expect(screen.getByText("TypeError: Cannot read property 'stage' of undefined")).toBeTruthy();
  const record = readLastCrash();
  expect(record).toMatchObject({ source: 'render', seen: true });
  expect(record?.componentStack).toContain('CaseRow');
});

it('renders the app again after Try again', async () => {
  await render(
    <AppErrorBoundary>
      <CaseRow />
    </AppErrorBoundary>,
  );
  shouldThrow = false;
  await fireEvent.press(screen.getByText('Try again'));
  expect(screen.getByText('Case row')).toBeTruthy();
});

// The boundary wraps the navigator, so retrying renders the failing route
// again; a deterministic error would trap the user without a restart.
it('restarts the app from the fallback', async () => {
  await render(
    <AppErrorBoundary>
      <CaseRow />
    </AppErrorBoundary>,
  );
  await fireEvent.press(screen.getByText('Restart app'));
  expect(mockReload).toHaveBeenCalledTimes(1);
});

it('retries in place when the bundle cannot be reloaded', async () => {
  mockReload.mockRejectedValue(new Error('updates disabled'));
  await render(
    <AppErrorBoundary>
      <CaseRow />
    </AppErrorBoundary>,
  );
  shouldThrow = false;
  await fireEvent.press(screen.getByText('Restart app'));
  expect(await screen.findByText('Case row')).toBeTruthy();
});

// A render error caught before the launch notice ran must not erase the fatal
// crash the previous launch ended with; that record is the only trace of it.
it('keeps an unannounced fatal crash over a caught render error', async () => {
  mockFiles.set(
    'file:///documents/verity-last-crash.json',
    JSON.stringify({
      version: 1,
      at: '2026-12-03T09:07:36.000Z',
      release: '1.98.0',
      route: '/',
      source: 'fatal',
      name: 'TypeError',
      message: 'earlier fatal',
      stack: null,
      componentStack: null,
      seen: false,
    }),
  );
  await render(
    <AppErrorBoundary>
      <CaseRow />
    </AppErrorBoundary>,
  );
  expect(screen.getByText('Something went wrong')).toBeTruthy();
  expect(readLastCrash()).toMatchObject({ source: 'fatal', message: 'earlier fatal' });
});
