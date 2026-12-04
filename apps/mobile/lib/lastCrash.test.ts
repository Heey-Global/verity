import {
  describeCrash,
  installFatalErrorCapture,
  readLastCrash,
  resetLastCrashForTests,
  setLastCrashRoute,
  takeUnseenCrash,
} from './lastCrash';

const mockFiles = new Map<string, string>();
let mockWriteFails = false;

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
      if (mockWriteFails) throw new Error('disk full');
      mockFiles.set(this.uri, content);
    }
    textSync() {
      const content = mockFiles.get(this.uri);
      if (content === undefined) throw new Error('missing');
      return content;
    }
  },
}));

type Handler = (error: unknown, isFatal?: boolean) => void;
const realErrorUtils = (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
let handler: Handler;
const previous = jest.fn<void, Parameters<Handler>>();

beforeEach(() => {
  mockFiles.clear();
  mockWriteFails = false;
  previous.mockReset();
  handler = previous;
  resetLastCrashForTests();
  (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
    getGlobalHandler: () => handler,
    setGlobalHandler: (next: Handler) => {
      handler = next;
    },
  };
});

afterAll(() => {
  (globalThis as { ErrorUtils?: unknown }).ErrorUtils = realErrorUtils;
});

function failing(message: string): Error {
  const error = new TypeError(message);
  error.stack = `TypeError: ${message}\n    at renderCaseRow (index.bundle:1:2345)`;
  return error;
}

// The iOS crash report of a fatal JavaScript error carries only React Native's
// frames. If the record is not written before the original handler runs, the
// native abort that handler triggers leaves nothing to find the cause with.
it('keeps a fatal error before handing it to React Native', () => {
  installFatalErrorCapture();
  setLastCrashRoute('/project/abc/qa');
  const error = failing("Cannot read property 'stage' of undefined");
  previous.mockImplementation(() => {
    expect(readLastCrash()?.message).toBe("Cannot read property 'stage' of undefined");
  });

  handler(error, true);

  expect(previous).toHaveBeenCalledWith(error, true);
  expect(readLastCrash()).toMatchObject({
    source: 'fatal',
    name: 'TypeError',
    route: '/project/abc/qa',
    seen: false,
  });
  expect(readLastCrash()?.stack).toContain('renderCaseRow');
});

it('leaves non-fatal errors to React Native alone', () => {
  installFatalErrorCapture();
  handler(failing('soft'), false);
  expect(readLastCrash()).toBeNull();
  expect(previous).toHaveBeenCalledTimes(1);
});

// A storage failure inside the handler would otherwise replace the original
// error, and React Native would report the wrong one.
it('still reports the original error when the record cannot be written', () => {
  installFatalErrorCapture();
  mockWriteFails = true;
  const error = failing('boom');
  expect(() => handler(error, true)).not.toThrow();
  expect(previous).toHaveBeenCalledWith(error, true);
});

// Building the record runs inside the handler too: a value that cannot be
// turned into text must not throw there and hide the original error.
it('reports a fatal value that cannot be turned into text', () => {
  installFatalErrorCapture();
  const odd = Object.create(null) as object;
  expect(() => handler(odd, true)).not.toThrow();
  expect(previous).toHaveBeenCalledWith(odd, true);
  expect(readLastCrash()).toMatchObject({ name: 'object', message: '(no readable message)' });
});

it('wraps the handler only once', () => {
  installFatalErrorCapture();
  const wrapped = handler;
  installFatalErrorCapture();
  expect(handler).toBe(wrapped);
});

it('announces a fatal crash once and keeps it for Diagnostics', () => {
  installFatalErrorCapture();
  handler(failing('boom'), true);

  expect(takeUnseenCrash()?.message).toBe('boom');
  expect(takeUnseenCrash()).toBeNull();
  expect(readLastCrash()).toMatchObject({ message: 'boom', seen: true });
});

it('ignores an unreadable or incomplete record', () => {
  mockFiles.set('file:///documents/verity-last-crash.json', '{not json');
  expect(readLastCrash()).toBeNull();
  expect(takeUnseenCrash()).toBeNull();
  // A record without a name or source would print "undefined" in the notice.
  mockFiles.set(
    'file:///documents/verity-last-crash.json',
    JSON.stringify({ version: 1, at: '2026-12-03T09:07:36.000Z', message: 'boom' }),
  );
  expect(readLastCrash()).toBeNull();
});

it('shares the message, route and stack', () => {
  installFatalErrorCapture();
  setLastCrashRoute('/session/1');
  handler(failing('boom'), true);
  const text = describeCrash(readLastCrash()!);
  expect(text).toContain('TypeError: boom');
  expect(text).toContain('Route: /session/1');
  expect(text).toContain('renderCaseRow');
});
