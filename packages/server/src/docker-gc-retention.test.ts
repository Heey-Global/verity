import { describe, expect, it } from 'vitest';
import { DerivedImageReferences } from './derived-image-references.js';
import { planImageRetention, planImageSweep, runDockerGc } from './docker-gc.js';
import type { DockerClient, DockerContainerSummary, DockerImageSummary } from './docker.js';
import { runtimeDiagnosticSnapshotSchema } from './runtime-diagnostics.js';

const SANDBOX = 'ghcr.io/heey-global/verity/verity-sandbox';
const SOURCE = 'https://github.com/Heey-Global/verity';

function image(partial: Partial<DockerImageSummary> & { id: string }): DockerImageSummary {
  return { repoTags: [], repoDigests: [], labels: {}, created: 0, size: 0, ...partial };
}

/** A devcontainer repository with a current, a previous and an older generation
 *  pinned by a stopped container, plus two sandbox releases and a fresh untagged
 *  Verity image: every way the sweep keeps an image without deleting it. */
const images = [
  image({ id: 'sha256:current', repoTags: ['verity-devc-acme-k8s:c'], created: 300, size: 3 }),
  image({ id: 'sha256:previous', repoTags: ['verity-devc-acme-k8s:b'], created: 200, size: 2 }),
  image({ id: 'sha256:pinned', repoTags: ['verity-devc-acme-k8s:a'], created: 100, size: 1 }),
  image({ id: 'sha256:selected', repoTags: ['verity-devc-acme-k8s:z'], created: 50, size: 4 }),
  image({ id: 'sha256:sandbox-new', repoDigests: [`${SANDBOX}@sha256:${'a'.repeat(64)}`] }),
  image({
    id: 'sha256:sandbox-rollback',
    repoDigests: [`${SANDBOX}@sha256:${'b'.repeat(64)}`],
    created: -1,
    size: 6,
  }),
  image({ id: 'sha256:fresh', labels: { 'org.opencontainers.image.source': SOURCE }, created: 99 }),
];
const input = {
  images,
  inUseImageIds: new Set(['sha256:current', 'sha256:sandbox-new', 'sha256:pinned']),
  keepPerRepo: 2,
  projectImages: {
    refs: new Set(['verity-devc-acme-k8s:z']),
    repositories: new Set(['verity-devc-acme-k8s']),
  },
  now: 100_000,
  untaggedReleaseImageMinAgeMs: 2_000,
};

describe('planImageRetention', () => {
  describe('idle repositories', () => {
    const hour = 60 * 60_000;
    const now = 10 * 24 * hour;
    const seconds = (ageMs: number) => (now - ageMs) / 1000;
    const idle = [
      image({
        id: 'sha256:newest',
        repoTags: ['verity-devc-acme-idle:c'],
        created: seconds(3 * hour),
        size: 5,
      }),
      image({
        id: 'sha256:older',
        repoTags: ['verity-devc-acme-idle:b'],
        created: seconds(4 * hour),
        size: 7,
      }),
    ];
    const base = {
      images: idle,
      inUseImageIds: new Set<string>(),
      keepPerRepo: 2,
      projectImages: { refs: new Set<string>(), repositories: new Set(['verity-devc-acme-idle']) },
      now,
    };

    it('keeps only the newest image when no project selects or runs any build', () => {
      const { plan, retained } = planImageRetention(base);
      expect(plan).toEqual([{ ref: 'verity-devc-acme-idle:b', imageId: 'sha256:older', size: 7 }]);
      expect(retained.map((entry) => [entry.imageId, entry.reason])).toEqual([
        ['sha256:newest', 'generation'],
      ]);
    });

    it('keeps a second image younger than an hour: it may be on its way to a project', () => {
      const young = [
        { ...idle[0]!, created: seconds(10 * 60_000) },
        { ...idle[1]!, created: seconds(30 * 60_000) },
      ];
      expect(planImageSweep({ ...base, images: young })).toEqual([]);
    });

    it.each([
      ['a container uses', { inUseImageIds: new Set(['sha256:newest']) }],
      [
        'a project selects',
        {
          projectImages: {
            refs: new Set(['verity-devc-acme-idle:c']),
            repositories: new Set(['verity-devc-acme-idle']),
          },
        },
      ],
    ])('keeps the rollback slot while %s the current build', (_, current) => {
      expect(planImageSweep({ ...base, ...current })).toEqual([]);
    });

    it('keeps no rollback build beside the image of a stopped container', () => {
      const stopped = {
        inUseImageIds: new Set(['sha256:newest']),
        runningImageIds: new Set<string>(),
      };
      expect(planImageSweep({ ...base, ...stopped })).toEqual([
        { ref: 'verity-devc-acme-idle:b', imageId: 'sha256:older', size: 7 },
      ]);
    });

    it('never removes the image a stopped container still holds', () => {
      const stopped = {
        inUseImageIds: new Set(['sha256:older']),
        runningImageIds: new Set<string>(),
      };
      expect(planImageSweep({ ...base, ...stopped })).toEqual([]);
    });

    it('keeps the rollback slot while a running container uses the current build', () => {
      const running = new Set(['sha256:newest']);
      expect(planImageSweep({ ...base, inUseImageIds: running, runningImageIds: running })).toEqual(
        [],
      );
    });

    it("changes nothing without the projects' selections", () => {
      expect(planImageSweep({ ...base, projectImages: undefined })).toEqual([]);
    });
  });

  it('names why each unused managed image survived the sweep', () => {
    const { plan, retained } = planImageRetention(input);
    expect(plan).toEqual([]);
    // Images a container references are left to the stopped-container pins.
    expect(retained).toEqual([
      {
        imageId: 'sha256:previous',
        reason: 'generation',
        refs: ['verity-devc-acme-k8s:b'],
        size: 2,
      },
      {
        imageId: 'sha256:selected',
        reason: 'project-reference',
        refs: ['verity-devc-acme-k8s:z'],
        size: 4,
      },
      {
        imageId: 'sha256:sandbox-rollback',
        reason: 'generation',
        refs: [`${SANDBOX}@sha256:${'b'.repeat(64)}`],
        size: 6,
      },
      { imageId: 'sha256:fresh', reason: 'recent-untagged', refs: [], size: 0 },
    ]);
  });

  it('never reports an image the plan removes as retained', () => {
    const { plan, retained } = planImageRetention({ ...input, keepPerRepo: 1 });
    expect(plan.map((entry) => entry.imageId)).toEqual(['sha256:previous']);
    expect(retained.map((entry) => entry.imageId)).not.toContain('sha256:previous');
  });

  it('plans exactly what planImageSweep plans', () => {
    for (const keepPerRepo of [0, 1, 2]) {
      expect(planImageRetention({ ...input, keepPerRepo }).plan).toEqual(
        planImageSweep({ ...input, keepPerRepo }),
      );
    }
  });
});

describe('runDockerGc kept image reasons', () => {
  it('lists stopped-container pins first, then retention reasons the diagnostics accept', async () => {
    const containers: DockerContainerSummary[] = [
      { id: 'live', imageId: 'sha256:current', state: 'running' },
      { id: 'sandbox', imageId: 'sha256:sandbox-new', state: 'running' },
      { id: 'parked', imageId: 'sha256:pinned', state: 'exited' },
    ];
    const docker = {
      listImages: () => Promise.resolve(images),
      listContainers: () => Promise.resolve(containers),
      removeImage: () => Promise.reject(new Error('nothing should be removed')),
    } as unknown as DockerClient;
    const report = await runDockerGc({
      docker,
      log: { info: () => undefined, warn: () => undefined },
      imagesOnly: true,
      imageReferences: new DerivedImageReferences(() => Promise.resolve(input.projectImages)),
      now: () => 100_000,
      policy: { untaggedReleaseImageMinAgeMs: 2_000 },
      freeBytes: () => Promise.resolve(500 * 1024 ** 3),
    });
    expect(report.errors).toEqual([]);
    expect(report.imagesRemoved).toEqual([]);
    expect(report.keptImageReasons.map((kept) => [kept.imageId, kept.reason])).toEqual([
      ['sha256:pinned', 'stopped-container'],
      ['sha256:previous', 'generation'],
      ['sha256:selected', 'project-reference'],
      ['sha256:sandbox-rollback', 'generation'],
      ['sha256:fresh', 'recent-untagged'],
    ]);
    expect(report.keptImageReasons[0]?.containers).toEqual(['parked']);
    // A field the diagnostics schema lacks would reject the whole storage section.
    const schema = runtimeDiagnosticSnapshotSchema.shape.storageReclamation
      .unwrap()
      .shape.lastGc.unwrap().shape.keptImageReasons;
    expect(schema.parse(report.keptImageReasons)).toEqual(report.keptImageReasons);
  });
});

// Observed: under disk pressure a 5.9 GB build stayed as a "generation" although
// its project selected and ran another image of the same repository.
describe('unselected generations under disk pressure', () => {
  const HOUR = 3_600;
  const now = 10 * HOUR * 1000;
  const repo = (id: string, tag: string, created: number) =>
    image({ id, repoTags: [`verity-devc-acme-web:${tag}`], created, size: 6 });
  const plan = (
    images: DockerImageSummary[],
    selected: string[],
    pressure: boolean,
    projectImages = true,
  ) =>
    planImageRetention({
      images,
      inUseImageIds: new Set(),
      keepPerRepo: 1,
      ...(projectImages
        ? {
            projectImages: {
              refs: new Set(selected),
              repositories: new Set(['verity-devc-acme-web']),
            },
          }
        : {}),
      dropUnselectedGenerations: pressure,
      now,
    }).plan.map((entry) => entry.imageId);

  const built = [repo('newest', 'n', 8 * HOUR), repo('chosen', 'c', 2 * HOUR)];

  it('drops the newest build when the project selects an older one', () => {
    expect(plan(built, ['verity-devc-acme-web:c'], true)).toEqual(['newest']);
    expect(plan(built, ['verity-devc-acme-web:c'], false)).toEqual([]);
  });

  it('keeps a build younger than an hour, which may be on its way to the project', () => {
    const young = [repo('newest', 'n', 10 * HOUR - 60), repo('chosen', 'c', 2 * HOUR)];
    expect(plan(young, ['verity-devc-acme-web:c'], true)).toEqual([]);
  });

  it('keeps the only generation of a repository nothing selects', () => {
    expect(plan(built, [], true)).toEqual(['chosen']);
  });

  it('keeps it without the projects’ selections', () => {
    expect(plan(built, [], true, false)).toEqual(['chosen']);
  });
});

describe('runDockerGc with a stopped sandbox', () => {
  it('removes the rollback build beside a stopped container and keeps its own image', async () => {
    const hour = 60 * 60_000;
    const now = 10 * 24 * hour;
    const images = [
      image({
        id: 'sha256:parked',
        repoTags: ['verity-devc-acme-nap:c'],
        created: (now - 3 * hour) / 1000,
      }),
      image({
        id: 'sha256:rollback',
        repoTags: ['verity-devc-acme-nap:b'],
        created: (now - 4 * hour) / 1000,
      }),
    ];
    const containers: DockerContainerSummary[] = [
      { id: 'sandbox', imageId: 'sha256:parked', state: 'exited' },
    ];
    const removed: string[] = [];
    const docker = {
      listImages: () => Promise.resolve(images),
      listContainers: () => Promise.resolve(containers),
      removeImage: (ref: string) => {
        removed.push(ref);
        return Promise.resolve();
      },
    } as unknown as DockerClient;
    const report = await runDockerGc({
      docker,
      log: { info: () => undefined, warn: () => undefined },
      imagesOnly: true,
      imageReferences: new DerivedImageReferences(() =>
        Promise.resolve({
          refs: new Set<string>(),
          repositories: new Set(['verity-devc-acme-nap']),
        }),
      ),
      now: () => now,
      freeBytes: () => Promise.resolve(500 * 1024 ** 3),
    });
    expect(report.errors).toEqual([]);
    expect(removed).toEqual(['verity-devc-acme-nap:b']);
    expect(report.keptImageReasons.map((kept) => [kept.imageId, kept.reason])).toEqual([
      ['sha256:parked', 'stopped-container'],
    ]);
  });
});
