import { describe, expect, it, vi } from 'vitest';
import { DerivedImageReferences } from './derived-image-references.js';
import { planImageRetention, runDockerGc } from './docker-gc.js';
import type { DockerClient, DockerContainerSummary, DockerImageSummary } from './docker.js';
import { runtimeDiagnosticSnapshotSchema } from './runtime-diagnostics.js';

const HOUR_MS = 60 * 60_000;
const NOW_MS = 1_000 * HOUR_MS;
/** Docker reports `created` in seconds. */
const hoursAgo = (hours: number) => (NOW_MS - hours * HOUR_MS) / 1000;

function image(partial: Partial<DockerImageSummary> & { id: string }): DockerImageSummary {
  return { repoTags: [], repoDigests: [], labels: {}, created: 0, size: 0, ...partial };
}

/** The production shape: a current tagged build plus earlier builds whose tag
 *  moved to a rebuild. */
const current = image({
  id: 'sha256:current',
  repoTags: ['verity-devc-heey-global-k8s:cdb278228f6a'],
  created: hoursAgo(0.5),
  size: 8,
});
const superseded = image({ id: 'sha256:superseded', created: hoursAgo(6), size: 8 });
const fresh = image({ id: 'sha256:fresh-rebuild', created: hoursAgo(0.5), size: 8 });
const legacy = image({ id: 'sha256:legacy', created: hoursAgo(500), size: 8 });

function snapshot(builtImageIds: string[]) {
  return {
    refs: new Set(['verity-devc-heey-global-k8s:cdb278228f6a']),
    repositories: new Set(['verity-devc-heey-global-k8s']),
    builtImageIds: new Set(builtImageIds),
  };
}

function plan(
  images: DockerImageSummary[],
  builtImageIds: string[],
  inUse: string[] = [],
  extra: { dropUnselectedGenerations?: boolean; keepPerRepo?: number } = {},
) {
  return planImageRetention({
    images,
    inUseImageIds: new Set(inUse),
    keepPerRepo: extra.keepPerRepo ?? 2,
    projectImages: snapshot(builtImageIds),
    now: NOW_MS,
    ...(extra.dropUnselectedGenerations === undefined
      ? {}
      : { dropUnselectedGenerations: extra.dropUnselectedGenerations }),
  });
}

describe('planImageRetention: untagged devcontainer builds', () => {
  it('removes an unused untagged image the Server recorded as its build, by image id', () => {
    const result = plan([current, superseded], ['sha256:current', 'sha256:superseded']);
    expect(result.plan).toEqual([
      { ref: 'sha256:superseded', imageId: 'sha256:superseded', size: 8, devcontainerBuild: true },
    ]);
    expect(result.retained.map((entry) => entry.imageId)).not.toContain('sha256:superseded');
  });

  it('keeps a recorded untagged build younger than an hour', () => {
    const result = plan([current, fresh], ['sha256:fresh-rebuild']);
    expect(result.plan).toEqual([]);
    expect(result.retained).toContainEqual({
      imageId: 'sha256:fresh-rebuild',
      reason: 'recent-untagged',
      refs: [],
      size: 8,
    });
  });

  it('keeps a recorded untagged build a container still uses', () => {
    const result = plan([current, superseded], ['sha256:superseded'], ['sha256:superseded']);
    expect(result.plan).toEqual([]);
    // A container's image is reported as a pin, not as a retention reason.
    expect(result.retained.map((entry) => entry.imageId)).not.toContain('sha256:superseded');
  });

  it('keeps a recorded untagged build a project selects by id', () => {
    const result = planImageRetention({
      images: [current, superseded],
      inUseImageIds: new Set(),
      keepPerRepo: 2,
      projectImages: {
        ...snapshot(['sha256:superseded']),
        refs: new Set(['sha256:superseded']),
      },
      now: NOW_MS,
    });
    expect(result.plan).toEqual([]);
    expect(result.retained).toContainEqual({
      imageId: 'sha256:superseded',
      reason: 'project-reference',
      refs: [],
      size: 8,
    });
  });

  it('never removes an untagged image without proof, however old, and says why', () => {
    for (const pressure of [false, true]) {
      const result = plan([current, legacy], [], [], {
        dropUnselectedGenerations: pressure,
        keepPerRepo: pressure ? 1 : 2,
      });
      expect(result.plan).toEqual([]);
      expect(result.retained).toContainEqual({
        imageId: 'sha256:legacy',
        reason: 'unproven-untagged',
        refs: [],
        size: 8,
      });
    }
    // Without the Server's records there is no proof at all.
    const blind = planImageRetention({
      images: [legacy],
      inUseImageIds: new Set(),
      keepPerRepo: 0,
      now: NOW_MS,
    });
    expect(blind.plan).toEqual([]);
  });

  it('does not treat a record as proof for an image that still has a digest', () => {
    const pulled = image({
      id: 'sha256:pulled',
      repoDigests: [`example.org/other@sha256:${'c'.repeat(64)}`],
      created: hoursAgo(50),
    });
    expect(plan([pulled], ['sha256:pulled']).plan).toEqual([]);
  });

  it('leaves the tagged plan unchanged when build records are added', () => {
    const tagged = [
      current,
      image({ id: 'sha256:b', repoTags: ['verity-devc-heey-global-k8s:b'], created: hoursAgo(3) }),
      image({ id: 'sha256:a', repoTags: ['verity-devc-heey-global-k8s:a'], created: hoursAgo(9) }),
    ];
    const ids = tagged.map((entry) => entry.id);
    for (const pressure of [false, true]) {
      const options = { dropUnselectedGenerations: pressure, keepPerRepo: pressure ? 1 : 2 };
      expect(plan(tagged, ids, [], options)).toEqual(plan(tagged, [], [], options));
    }
    expect(plan(tagged, ids).plan).toEqual([
      { ref: 'verity-devc-heey-global-k8s:a', imageId: 'sha256:a', size: 0 },
    ]);
  });
});

describe('runDockerGc: untagged devcontainer builds', () => {
  it('removes proven builds by id, audits them, and reports the unproven ones', async () => {
    let images = [current, superseded, fresh, legacy];
    const containers: DockerContainerSummary[] = [
      { id: 'live', imageId: 'sha256:current', state: 'running' },
    ];
    const removeImage = vi.fn(async (ref: string) => {
      images = images.filter((entry) => entry.id !== ref);
    });
    const docker = {
      listImages: () => Promise.resolve(images),
      listContainers: () => Promise.resolve(containers),
      removeImage,
    } as unknown as DockerClient;
    const removed: Array<{ ref: string; imageId: string }> = [];
    const report = await runDockerGc({
      docker,
      log: { info: () => undefined, warn: () => undefined },
      imagesOnly: true,
      imageReferences: new DerivedImageReferences(() =>
        Promise.resolve(snapshot(['sha256:current', 'sha256:superseded', 'sha256:fresh-rebuild'])),
      ),
      onProjectImageRemoved: async (entry) => {
        removed.push(entry);
      },
      now: () => NOW_MS,
      freeBytes: () => Promise.resolve(500 * 1024 ** 3),
    });
    expect(report.errors).toEqual([]);
    expect(removeImage.mock.calls).toEqual([['sha256:superseded']]);
    expect(report.imagesRemoved).toEqual(['sha256:superseded']);
    expect(removed).toEqual([{ ref: 'sha256:superseded', imageId: 'sha256:superseded' }]);
    expect(report.keptImageReasons.map((kept) => [kept.imageId, kept.reason])).toEqual([
      ['sha256:fresh-rebuild', 'recent-untagged'],
      ['sha256:legacy', 'unproven-untagged'],
    ]);
    const schema = runtimeDiagnosticSnapshotSchema.shape.storageReclamation
      .unwrap()
      .shape.lastGc.unwrap().shape.keptImageReasons;
    expect(schema.safeParse(report.keptImageReasons).success).toBe(true);
  });
});
