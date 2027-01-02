import type { PublicPreviewShareRecord } from '@verity/store';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createPreviewShareChanges } from './preview-share-changes.js';
import type { ServerContext } from './server-context.js';
import { installPreviews } from './server-previews.js';

const share = { id: 's1', projectId: 'p1' } as PublicPreviewShareRecord;

function store(applies = true) {
  return {
    createPublicPreviewShare: vi.fn(async () => share),
    transitionPublicPreviewShare: vi.fn(async () => (applies ? share : undefined)),
    lockPublicPreviewSharePin: vi.fn(async () => undefined),
    getPublicPreviewShare: vi.fn(async () => share),
  };
}

// Devices re-read a project's shares only when told to; the server re-reads
// them for watchers every two minutes at most. A write that does not announce
// itself leaves a stopped or new share on the phone for that long.
it('announces creation, transitions and a PIN lockout of a share', async () => {
  const changes = createPreviewShareChanges(store());
  const announced: string[] = [];
  const stop = changes.onChange((projectId) => announced.push(projectId));
  await changes.create({} as never);
  await changes.transition('s1', ['active'], 'revoking');
  await changes.lockPin('s1');
  expect(announced).toEqual(['p1', 'p1', 'p1']);
  stop();
  await changes.create({} as never);
  expect(announced).toHaveLength(3);
});

it('announces nothing for a transition that did not apply, and survives a failing listener', async () => {
  const changes = createPreviewShareChanges(store(false));
  const listener = vi.fn();
  changes.onChange(listener);
  expect(await changes.transition('s1', ['active'], 'revoking')).toBeUndefined();
  expect(listener).not.toHaveBeenCalled();
  const failing = createPreviewShareChanges(store());
  failing.onChange(() => {
    throw new Error('listener');
  });
  await expect(failing.create({} as never)).resolves.toBe(share);
});

it('invalidates the project share list the app watches', async () => {
  const changes = createPreviewShareChanges(store());
  const invalidate = vi.fn();
  const app = Fastify();
  installPreviews(app, {
    deps: {
      eventStore: { sessionPreviews: { onChange: () => () => true } },
      previewShareManager: { changes },
    },
    resources: { invalidate },
  } as unknown as ServerContext);
  await app.ready();
  await changes.create({} as never);
  expect(invalidate).toHaveBeenCalledWith('/projects/p1/public-shares');
  await app.close();
  await changes.create({} as never);
  expect(invalidate).toHaveBeenCalledTimes(1);
});
