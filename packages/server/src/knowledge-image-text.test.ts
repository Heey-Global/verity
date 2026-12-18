import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ingestKnowledgeBytes, knowledgeExtractionPath } from './knowledge-file-ingest.js';
import {
  backfillImageText,
  createImageTextExtractor,
  IMAGE_TEXT_HEADING,
  IMAGE_TEXT_MAX_BYTES,
  imageMediaType,
  type ImageTextExtractorDeps,
} from './knowledge-image-text.js';

// A 1×1 PNG: real bytes, so the regular extractor writes the artifact the model
// section is appended to.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const RELATIVE = 'sources/matrix/room/attachments/event-receipt.png';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'verity-image-text-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function extractor(answer: string | undefined, overrides: Partial<ImageTextExtractorDeps> = {}) {
  const query = vi.fn<ImageTextExtractorDeps['query']>(async () => answer);
  const onError = vi.fn();
  const modelFor = vi.fn(async () => 'claude-opus-5-5');
  return {
    query,
    onError,
    modelFor,
    instance: createImageTextExtractor({ query, cwd: '/repo', modelFor, onError, ...overrides }),
  };
}

const artifact = () => readFile(knowledgeExtractionPath(root, RELATIVE), 'utf8');

it('skips extraction when the project has no available model', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  const before = await artifact();
  const { instance, query, onError } = extractor('Excluded agent response', {
    modelFor: async () => undefined,
  });
  instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG });
  await instance.idle();
  expect(query).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledTimes(1);
  expect(await artifact()).toBe(before);
});

it("appends the model's transcription to the image's artifact using the project model", async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  const { instance, query, modelFor } = extractor('ACME GmbH\nTotal 42,00 EUR');

  expect(instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG })).toBe(
    true,
  );
  await instance.idle();

  expect(modelFor).toHaveBeenCalledWith('p1');
  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({
      model: 'claude-opus-5-5',
      attachments: [{ kind: 'image', mediaType: 'image/png', data: PNG.toString('base64') }],
    }),
  );
  const markdown = await artifact();
  expect(markdown).toContain(`Source: ${RELATIVE}`);
  expect(markdown).toContain(`## ${IMAGE_TEXT_HEADING}\n\nACME GmbH\nTotal 42,00 EUR\n`);
});

it('does not ask the model again for a re-delivered image', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  const first = extractor('Hello');
  first.instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG });
  await first.instance.idle();
  const retry = extractor('Hello again');
  retry.instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG });
  await retry.instance.idle();

  expect(retry.query).not.toHaveBeenCalled();
  expect((await artifact()).split(`## ${IMAGE_TEXT_HEADING}`)).toHaveLength(2);
});

it('writes nothing when the image was redacted while the model was reading it', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  const before = await artifact();
  const { instance } = extractor(undefined, {
    query: async () => {
      await unlink(join(root, RELATIVE));
      return 'Secret';
    },
  });
  instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG });
  await instance.idle();

  expect(await artifact()).toBe(before);
});

it('records a failed call as an error, not as an image without text', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  const { instance, onError } = extractor(undefined);
  instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG });
  await instance.idle();

  expect(onError).toHaveBeenCalledTimes(1);
  expect(await artifact()).not.toContain(IMAGE_TEXT_HEADING);

  const empty = extractor('NO_TEXT');
  empty.instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: PNG });
  await empty.instance.idle();
  expect(await artifact()).toContain(`## ${IMAGE_TEXT_HEADING}\n\n_No legible text._\n`);
});

it('ignores files that are not images, and images too large to send', async () => {
  const { instance, query } = extractor('x');
  const text = Buffer.from('%PDF-1.7 not an image');
  await writeFile(join(root, 'doc.pdf'), text);

  expect(instance.enqueue({ projectId: 'p1', root, relativePath: 'doc.pdf', bytes: text })).toBe(
    false,
  );
  const huge = Buffer.concat([PNG, Buffer.alloc(IMAGE_TEXT_MAX_BYTES)]);
  expect(instance.enqueue({ projectId: 'p1', root, relativePath: RELATIVE, bytes: huge })).toBe(
    false,
  );
  await instance.idle();
  expect(query).not.toHaveBeenCalled();
});

it('recognises image types by content rather than file name', () => {
  expect(imageMediaType(PNG)).toBe('image/png');
  expect(imageMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
  expect(imageMediaType(Buffer.from('GIF89a......'))).toBe('image/gif');
  expect(imageMediaType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
  expect(imageMediaType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(undefined);
});

// Images stored before extraction ran (or while it was not wired) never got text.
it('transcribes stored images that have no text yet, once', async () => {
  const older = 'sources/documents/screens/settings.png';
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  await ingestKnowledgeBytes(root, older, PNG);
  await ingestKnowledgeBytes(root, 'sources/documents/notes.md', Buffer.from('# Notes'));
  const { instance, query } = extractor('Settings');
  expect(await backfillImageText(instance, { projectId: 'p1', root })).toBe(2);
  await instance.idle();
  expect(query).toHaveBeenCalledTimes(2);
  expect(await artifact()).toContain(`## ${IMAGE_TEXT_HEADING}`);
  // A second start finds nothing left to do.
  expect(await backfillImageText(instance, { projectId: 'p1', root })).toBe(0);
  await instance.idle();
  expect(query).toHaveBeenCalledTimes(2);
});

it('settles an image the model answered and retries a failed call on a few starts only', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  // The model is unreachable: retried on the next starts, then left alone.
  for (let start = 0; start < 3; start++) {
    const down = extractor('ignored', {
      query: vi.fn<ImageTextExtractorDeps['query']>(async () => {
        throw new Error('gateway unavailable');
      }),
    });
    expect(await backfillImageText(down.instance, { projectId: 'p1', root })).toBe(1);
    await down.instance.idle();
  }
  const later = extractor('Receipt');
  expect(await backfillImageText(later.instance, { projectId: 'p1', root })).toBe(0);
  // A different image stored later at the same path is read again, and a
  // transcription settles it.
  await writeFile(join(root, RELATIVE), Buffer.concat([PNG, Buffer.from([0])]));
  const answered = extractor('Receipt');
  expect(await backfillImageText(answered.instance, { projectId: 'p1', root })).toBe(1);
  await answered.instance.idle();
  expect(await backfillImageText(answered.instance, { projectId: 'p1', root })).toBe(0);
});

it('counts a missing model and an empty answer as failed attempts', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  const noModel = extractor('Receipt', { modelFor: async () => undefined });
  for (let start = 0; start < 2; start++) {
    expect(await backfillImageText(noModel.instance, { projectId: 'p1', root })).toBe(1);
    await noModel.instance.idle();
  }
  const empty = extractor('  ');
  expect(await backfillImageText(empty.instance, { projectId: 'p1', root })).toBe(1);
  await empty.instance.idle();
  expect(await backfillImageText(empty.instance, { projectId: 'p1', root })).toBe(0);
  expect(empty.onError).toHaveBeenCalledTimes(1);
});

it('still reads an image that was only queued when the server stopped', async () => {
  await ingestKnowledgeBytes(root, RELATIVE, PNG);
  // A queue that never runs, like one cut short by a restart.
  expect(await backfillImageText({ enqueue: () => true }, { projectId: 'p1', root })).toBe(1);
  const { instance, query } = extractor('Receipt');
  expect(await backfillImageText(instance, { projectId: 'p1', root })).toBe(1);
  await instance.idle();
  expect(query).toHaveBeenCalledTimes(1);
});
