import { renderHook, waitFor } from '@testing-library/react-native';
import { forgetStoredImages } from '../lib/storedImages';
import { useAttachmentImageSource, usePinnedImageSource } from './useAttachmentImageSource';

/** Paths of files that exist, as the fake file system sees them. */
const mockFiles = new Set<string>();
jest.mock('expo-file-system', () => {
  const join = (parts: unknown[]) =>
    parts
      .map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri))
      .join('/');
  class Directory {
    readonly uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    create() {}
    get exists() {
      return [...mockFiles].some((path) => path.startsWith(`${this.uri}/`));
    }
    delete() {
      for (const path of [...mockFiles])
        if (path.startsWith(`${this.uri}/`)) mockFiles.delete(path);
    }
  }
  class File {
    readonly uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    delete() {
      mockFiles.delete(this.uri);
    }
    async move(destination: { uri: string }) {
      mockFiles.delete(this.uri);
      mockFiles.add(destination.uri);
    }
  }
  return { Directory, File, Paths: { cache: 'file:///cache' } };
});
const mockDownload = jest.fn(async ({ destination }: { destination: string }) => {
  mockFiles.add(destination);
  return destination;
});
jest.mock('../lib/pinnedTransport', () => ({
  downloadPinnedFile: (input: { destination: string }) => mockDownload(input),
}));
jest.mock('../lib/client', () => ({ getVerityBaseUrl: () => 'https://core.example' }));
jest.mock('../lib/authToken', () => ({ getAuthToken: () => 'token' }));
jest.mock('../lib/serverProfile', () => ({
  getServerProfile: () => ({
    endpoints: [{ url: 'https://core.example', transport: 'direct', tlsPin: 'pin' }],
  }),
}));

const image = { id: 'a'.repeat(64), mediaType: 'image/png' };

beforeEach(() => {
  mockFiles.clear();
  mockDownload.mockClear();
});

// A stored attachment is named by the hash of its bytes. Each view downloaded
// it again and deleted it when it left: scrolling a transcript or reopening a
// session fetched every image anew, about 1 MB each over a pinned connection.
describe('content-addressed images over a pinned connection', () => {
  it('downloads an image once and serves later views from the stored copy', async () => {
    const first = await renderHook(() => useAttachmentImageSource(image));
    await waitFor(() => expect(first.result.current?.uri).toMatch(/aaaa$/u));
    const stored = first.result.current!.uri;
    await first.unmount();
    // Leaving the view keeps the copy.
    expect(mockFiles.has(stored!)).toBe(true);
    const second = await renderHook(() => useAttachmentImageSource(image));
    await waitFor(() => expect(second.result.current?.uri).toBe(stored));
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('shares one download between views showing the image at once', async () => {
    let finish!: () => void;
    mockDownload.mockImplementationOnce(
      ({ destination }: { destination: string }) =>
        new Promise((resolve) => {
          finish = () => {
            mockFiles.add(destination);
            resolve(destination);
          };
        }),
    );
    const one = await renderHook(() => useAttachmentImageSource(image));
    const two = await renderHook(() => useAttachmentImageSource(image));
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(one.result.current).toBeUndefined();
    expect(two.result.current).toBeUndefined();
    finish();
    await waitFor(() => expect(one.result.current?.uri).toBeDefined());
    await waitFor(() => expect(two.result.current?.uri).toBe(one.result.current?.uri));
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });

  it('moves a download another view queued to the front once the image is in view', async () => {
    // Home's thumbnails start the download in the background; the review that
    // opens next shares it and must not wait behind the rest of the queue.
    let priority!: { urgent: boolean; promote?: () => void };
    let finish!: () => void;
    mockDownload.mockImplementationOnce(
      (input: { destination: string; priority?: typeof priority }) =>
        new Promise((resolve) => {
          priority = input.priority!;
          finish = () => {
            mockFiles.add(input.destination);
            resolve(input.destination);
          };
        }),
    );
    const promote = jest.fn();
    await renderHook(() => useAttachmentImageSource(image));
    expect(priority.urgent).toBe(false);
    priority.promote = promote;
    const review = await renderHook(() => useAttachmentImageSource(image, { urgent: true }));
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(priority.urgent).toBe(true);
    expect(promote).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(review.result.current?.uri).toMatch(/aaaa$/u));
  });

  // Kept images belong to the server's sessions; forgetting the server's
  // credentials must not leave them on the device.
  it('forgets the kept images with the server', async () => {
    const first = await renderHook(() => useAttachmentImageSource(image));
    await waitFor(() => expect(first.result.current?.uri).toBeDefined());
    await first.unmount();
    forgetStoredImages('https://core.example');
    expect(mockFiles.size).toBe(0);
    const second = await renderHook(() => useAttachmentImageSource(image));
    await waitFor(() => expect(second.result.current?.uri).toBeDefined());
    expect(mockDownload).toHaveBeenCalledTimes(2);
  });

  // A download that outlives the forgetting of its server ran on the
  // forgotten credentials: it must not put the image back on the device.
  it('keeps nothing from a download that finishes after the server was forgotten', async () => {
    let finish!: () => void;
    mockDownload.mockImplementationOnce(
      ({ destination }: { destination: string }) =>
        new Promise((resolve) => {
          finish = () => {
            mockFiles.add(destination);
            resolve(destination);
          };
        }),
    );
    const view = await renderHook(() => useAttachmentImageSource(image));
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1));
    forgetStoredImages('https://core.example');
    finish();
    await waitFor(() => expect(mockFiles.size).toBe(0));
    expect(view.result.current).toBeUndefined();
  });

  // Session files change under the same path: they must not be kept.
  it('still downloads a file that is not content-addressed for each view', async () => {
    const source = { uri: 'https://core.example/sessions/s1/files/raw?path=a.png' };
    const view = async () =>
      await renderHook(() => usePinnedImageSource(source, 'session-file-a.png'));
    const first = await view();
    await waitFor(() => expect(first.result.current?.uri).toBeDefined());
    await first.unmount();
    const second = await view();
    await waitFor(() => expect(second.result.current?.uri).toBeDefined());
    expect(mockDownload).toHaveBeenCalledTimes(2);
  });
});
