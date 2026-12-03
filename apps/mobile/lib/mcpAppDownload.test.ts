const mockShareAsync = jest.fn(async (..._args: unknown[]) => undefined);
const mockWrites: { uri: string; bytes: Uint8Array }[] = [];

jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');
    }
    create() {}
  }
  class File {
    uri: string;
    constructor(parent: { uri: string }, name: string) {
      this.uri = `${parent.uri}/${name}`;
    }
    write(bytes: Uint8Array) {
      mockWrites.push({ uri: this.uri, bytes });
    }
  }
  return { Directory, File, Paths: { cache: 'file:///cache' } };
});
jest.mock('expo-crypto', () => ({ randomUUID: () => 'request' }));
jest.mock('./sessionFileUi', () => ({
  loadSharingModule: async () => ({
    isAvailableAsync: async () => true,
    shareAsync: (...args: unknown[]) => mockShareAsync(...args),
  }),
}));

import {
  MAX_DOWNLOAD_BYTES,
  MAX_DOWNLOAD_FILES,
  downloadName,
  mcpAppDownloads,
} from './mcpAppDownload.shared';
import { downloadMcpAppFiles } from './mcpAppDownload.native';

const embedded = (resource: Record<string, unknown>) => ({ type: 'resource', resource });
type Params = Parameters<typeof mcpAppDownloads>[0];
const request = (...contents: unknown[]) => ({ contents }) as unknown as Params;

beforeEach(() => {
  mockShareAsync.mockClear();
  mockWrites.length = 0;
});

it('decodes embedded text and base64 files', () => {
  const files = mcpAppDownloads(
    request(
      embedded({ uri: 'file:///exports/notes.txt', mimeType: 'text/plain', text: 'hä' }),
      embedded({ uri: 'file:///a/scan.pdf', mimeType: 'application/pdf', blob: btoa('%PDF') }),
    ),
  );
  expect(files).toEqual([
    { name: 'notes.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode('hä') },
    { name: 'scan.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('%PDF') },
  ]);
});

// A resource link would make Verity fetch an address the app picked, with Verity's
// network position; only content the app hands over itself is saved.
it('refuses resource links and malformed entries', () => {
  expect(
    mcpAppDownloads(request({ type: 'resource_link', uri: 'http://169.254.169.254/', name: 'x' })),
  ).toEqual(expect.any(String));
  expect(mcpAppDownloads(request())).toEqual(expect.any(String));
  expect(mcpAppDownloads(request(embedded({ uri: 'file:///a' })))).toEqual(expect.any(String));
  expect(mcpAppDownloads(request(embedded({ uri: 'file:///a', blob: '%%%' })))).toEqual(
    expect.any(String),
  );
});

it('bounds the number and size of files', () => {
  const one = embedded({ uri: 'file:///a.txt', text: 'a' });
  expect(mcpAppDownloads(request(...Array(MAX_DOWNLOAD_FILES).fill(one)))).toHaveLength(
    MAX_DOWNLOAD_FILES,
  );
  expect(mcpAppDownloads(request(...Array(MAX_DOWNLOAD_FILES + 1).fill(one)))).toEqual(
    expect.any(String),
  );
  const half = 'x'.repeat(MAX_DOWNLOAD_BYTES / 2 + 1);
  expect(
    mcpAppDownloads(
      request(
        embedded({ uri: 'file:///a', text: half }),
        embedded({ uri: 'file:///b', text: half }),
      ),
    ),
  ).toEqual(expect.any(String));
});

it('keeps file names to one plain segment', () => {
  expect(downloadName('file:///x/..%2F..%2Fetc%2Fpasswd')).toBe('_.._etc_passwd');
  expect(downloadName('https://example.com/report%20Q4.pdf?token=1')).toBe('report_Q4.pdf');
  expect(downloadName('ui://app/')).toBe('download');
  expect(downloadName('file:///..')).toBe('download');
  // A cut long name must not start with a dot either.
  expect(downloadName(`file:///${'a'.repeat(10)}.${'b'.repeat(119)}`)).toBe('b'.repeat(119));
});

it('numbers repeated names within one request', () => {
  const one = embedded({ uri: 'file:///a.txt', text: 'a' });
  const files = mcpAppDownloads(request(one, one));
  expect(Array.isArray(files) && files.map((file) => file.name)).toEqual(['a.txt', '2-a.txt']);
  const tricky = mcpAppDownloads(
    request(
      embedded({ uri: 'file:///a.txt', text: 'a' }),
      embedded({ uri: 'file:///2-a.txt', text: 'b' }),
      embedded({ uri: 'file:///A.TXT', text: 'c' }),
    ),
  );
  expect(Array.isArray(tricky) && tricky.map((file) => file.name)).toEqual([
    'a.txt',
    '2-a.txt',
    '3-A.TXT',
  ]);
});

it('saves each file and hands it to the share sheet, reporting failures to the app', async () => {
  await expect(
    downloadMcpAppFiles(
      request(embedded({ uri: 'file:///a.csv', mimeType: 'text/csv', text: 'a' })),
    ),
  ).resolves.toEqual({});
  expect(mockWrites.map((write) => write.uri)).toEqual([
    'file:///cache/mcp-app-downloads/request/a.csv',
  ]);
  expect(mockShareAsync).toHaveBeenCalledWith('file:///cache/mcp-app-downloads/request/a.csv', {
    mimeType: 'text/csv',
    dialogTitle: 'a.csv',
  });
  mockShareAsync.mockRejectedValueOnce(new Error('denied'));
  await expect(
    downloadMcpAppFiles(request(embedded({ uri: 'file:///a.csv', text: 'a' }))),
  ).resolves.toMatchObject({ isError: true });
  await expect(downloadMcpAppFiles(request())).resolves.toMatchObject({ isError: true });
});

it('refuses a second download while one is still open', async () => {
  let close!: () => void;
  mockShareAsync.mockImplementationOnce(
    () => new Promise<undefined>((resolve) => (close = () => resolve(undefined))),
  );
  const first = downloadMcpAppFiles(request(embedded({ uri: 'file:///a.txt', text: 'a' })));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await expect(
    downloadMcpAppFiles(request(embedded({ uri: 'file:///b.txt', text: 'b' }))),
  ).resolves.toMatchObject({ isError: true });
  close();
  await expect(first).resolves.toEqual({});
  await expect(
    downloadMcpAppFiles(request(embedded({ uri: 'file:///b.txt', text: 'b' }))),
  ).resolves.toEqual({});
});
