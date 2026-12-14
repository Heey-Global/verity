import type { VerityClient } from '@verity/mobile';
import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { openFileWith } from '../components/files/session/useFileExport';
import { useChatFileLinks } from './useChatFileLinks';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../components/files/session/useFileExport', () => ({ openFileWith: jest.fn() }));

const baseUrl = 'https://verity.example';
const file = (path: string) => ({
  path,
  name: 'Brief.pdf',
  kind: 'file',
  size: null,
  modifiedAt: null,
});

async function setup(duplicate = false) {
  const client = {
    sessionFileDownloadUrl: jest.fn(),
    downloadSessionFile: jest.fn(),
    getSessionFileContent: jest.fn(),
    listSessionFiles: jest.fn(async (_id: string, path: string, root: string) => ({
      path,
      root,
      truncated: false,
      entries:
        root !== 'knowledge'
          ? duplicate
            ? [file('Brief.pdf')]
            : []
          : path === 'insights'
            ? [file('insights/Brief.pdf')]
            : [{ ...file('insights'), name: 'insights', kind: 'directory' }],
    })),
  };
  return {
    client,
    ...(await renderHook(() =>
      useChatFileLinks(client as unknown as VerityClient, 's1', 'p1', baseUrl),
    )),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

it('hands off the original PDF after verifying the root without opening the file browser', async () => {
  const { client, result } = await setup();
  await act(async () => result.current.openSessionFile('insights/Brief.pdf', 'knowledge'));

  expect(client.listSessionFiles).toHaveBeenCalledWith('s1', '', 'knowledge');
  expect(client.listSessionFiles).toHaveBeenCalledTimes(1);
  expect(client.getSessionFileContent).not.toHaveBeenCalled();
  expect(result.current.files).toBeNull();
  const [[source, path]] = jest.mocked(openFileWith).mock.calls;
  source.downloadUrl(path);
  expect(client.sessionFileDownloadUrl).toHaveBeenCalledWith(
    's1',
    'insights/Brief.pdf',
    'knowledge',
  );
});

it('opens the same hand-off for an old file name once it resolves uniquely', async () => {
  const { result } = await setup();
  await act(async () => result.current.openSessionFile('Brief.pdf', 'by-name'));
  expect(openFileWith).toHaveBeenCalledWith(
    expect.anything(),
    'insights/Brief.pdf',
    expect.any(Function),
  );
});

it('explains ambiguity without opening a chooser or downloading either file', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    const { result } = await setup(true);
    await act(async () => result.current.openSessionFile('Brief.pdf', 'by-name'));
    expect(alert).toHaveBeenCalledWith('File path required', expect.stringContaining('Brief.pdf'));
    expect(openFileWith).not.toHaveBeenCalled();
    expect(result.current.files).toBeNull();
  } finally {
    alert.mockRestore();
  }
});

it('uses the existing image and files previews with the resolved root', async () => {
  const { result } = await setup();
  await act(async () => result.current.openSessionFile('insights/layout.png', 'knowledge'));
  expect(result.current.image).toMatchObject({ root: 'knowledge', path: 'insights/layout.png' });
  await act(async () => result.current.openSessionFile('docs/agenda.md'));
  expect(result.current.files).toEqual({ root: 'worktree', path: 'docs/agenda.md' });
});

it('does not open a Wiki link when the server does not confirm the requested root', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    const { client, result } = await setup();
    client.listSessionFiles.mockRejectedValueOnce(
      new Error('Update the Verity server to browse Knowledge files'),
    );
    await act(async () => result.current.openSessionFile('insights/Brief.pdf', 'knowledge'));
    expect(openFileWith).not.toHaveBeenCalled();
    expect(result.current.files).toBeNull();
    expect(alert).toHaveBeenCalledWith('Could not open file', expect.stringContaining('Update'));
  } finally {
    alert.mockRestore();
  }
});

it('invalidates an earlier hand-off when another file is opened', async () => {
  const { result } = await setup();
  await act(async () => result.current.openSessionFile('Brief.pdf'));
  const [, , active] = jest.mocked(openFileWith).mock.calls[0];
  expect(active?.()).toBe(true);
  await act(async () => result.current.openSessionFile('Agenda.md'));
  expect(active?.()).toBe(false);
});

it('ignores a stale image failure after another file opens', async () => {
  const { result } = await setup();
  await act(async () => result.current.openSessionFile('layout.png'));
  const staleFailure = result.current.imageUnavailable;
  await act(async () => result.current.openSessionFile('Agenda.md'));
  await act(async () => staleFailure());
  expect(result.current.files).toEqual({ root: 'worktree', path: 'Agenda.md' });
});
