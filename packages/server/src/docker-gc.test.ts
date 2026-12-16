import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DOCKER_GC_POLICY,
  planImageSweep,
  planVolumeSweep,
  planBuilderVolumeSweep,
  planRelaySweep,
  runDockerGc,
  describeBuildCapacityReclamation,
  dockerGcDiagnostics,
  startDockerGcScheduler,
  type DockerGcDeps,
} from './docker-gc.js';
import type { DockerGcReport } from './docker-gc.js';
import { devcontainerImageTag, DEVCONTAINER_IMAGE_PREFIX } from './provisioner.js';
import { DockerError } from './docker.js';
import type {
  DockerClient,
  DockerContainerSummary,
  DockerImageSummary,
  DockerVolumeSummary,
} from './docker.js';

const ANON_LABEL = 'com.docker.volume.anonymous';
/** A daemon-generated anonymous volume name: 64 lowercase hex chars. */
const anonName = (seed: string): string => seed.repeat(64).slice(0, 64);

function image(partial: Partial<DockerImageSummary> & { id: string }): DockerImageSummary {
  return { repoTags: [], repoDigests: [], labels: {}, created: 0, size: 0, ...partial };
}

function volume(partial: Partial<DockerVolumeSummary> & { name: string }): DockerVolumeSummary {
  return { labels: { [ANON_LABEL]: '' }, ...partial };
}

const RELAY_COMPONENT = 'project-relay';
/** Value the component label carried before ADR 0013; still collectable. */
const LEGACY_RELAY_COMPONENT = 'project-broker-relay';
/** The clock every relay-sweep case is written against. */
const NOW_MS = Date.parse('2026-07-21T12:00:00Z');
/** Unix SECONDS — the Engine's unit for a container summary's creation time. */
const secondsAgo = (ms: number): number => (NOW_MS - ms) / 1000;

function relay(
  id: string,
  labels: Record<string, string>,
  created = secondsAgo(6 * 60 * 60_000),
): DockerContainerSummary {
  return {
    id,
    imageId: 'sha256:relay',
    names: [id],
    labels: { 'verity.component': RELAY_COMPONENT, ...labels },
    created,
  };
}

function sandbox(
  id: string,
  projectId: string,
  generation: string,
  created = secondsAgo(6 * 60 * 60_000),
): DockerContainerSummary {
  return {
    id,
    imageId: 'sha256:sandbox',
    names: [id],
    labels: { 'verity.project-id': projectId, 'verity.container-generation': generation },
    created,
  };
}

const identity = (projectId: string, generation: string): Record<string, string> => ({
  'verity.project-id': projectId,
  'verity.container-generation': generation,
});

const silentLog = { info: () => undefined, warn: () => undefined };

describe('planImageSweep', () => {
  it('keeps the newest N generations per repository and retires the rest', () => {
    const images = [
      image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:aaa'], created: 300, size: 10 }),
      image({ id: 'sha256:mid', repoTags: ['verity-devc-acme-web:bbb'], created: 200, size: 20 }),
      image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:ccc'], created: 100, size: 30 }),
    ];
    const plan = planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 2 });
    expect(plan).toEqual([{ ref: 'verity-devc-acme-web:ccc', imageId: 'sha256:old', size: 30 }]);
  });

  it('groups per repository, so one busy repo does not evict another', () => {
    const images = [
      image({ id: 'sha256:w1', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
      image({ id: 'sha256:w2', repoTags: ['verity-devc-acme-web:b'], created: 200 }),
      image({ id: 'sha256:a1', repoTags: ['verity-devc-acme-api:a'], created: 100 }),
    ];
    const plan = planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 1 });
    expect(plan.map((entry) => entry.ref)).toEqual(['verity-devc-acme-web:b']);
  });

  it('counts image generations rather than multiple tags of the same generation', () => {
    const images = [
      image({
        id: 'sha256:new',
        repoTags: ['verity-devc-acme-web:new', 'verity-devc-acme-web:alias'],
        created: 300,
      }),
      image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:old'], created: 200 }),
    ];
    expect(
      planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 1 }).map(
        (entry) => entry.ref,
      ),
    ).toEqual(['verity-devc-acme-web:old']);
  });

  it('never retires an image a container still references, however old', () => {
    const images = [
      image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
      image({ id: 'sha256:mid', repoTags: ['verity-devc-acme-web:b'], created: 200 }),
      image({ id: 'sha256:pinned', repoTags: ['verity-devc-acme-web:c'], created: 100 }),
    ];
    const plan = planImageSweep({
      images,
      inUseImageIds: new Set(['sha256:pinned']),
      keepPerRepo: 1,
    });
    expect(plan.map((entry) => entry.ref)).toEqual(['verity-devc-acme-web:b']);
  });

  it('ignores every image outside the devcontainer prefix', () => {
    const images = [
      image({ id: 'sha256:pg1', repoTags: ['postgres:18-alpine'], created: 300 }),
      image({ id: 'sha256:pg2', repoTags: ['postgres:17-alpine'], created: 200 }),
      image({
        id: 'sha256:sb',
        repoTags: ['ghcr.io/heey-global/verity-sandbox:latest'],
        created: 1,
      }),
      image({ id: 'sha256:srv', repoTags: ['verity-server:local'], created: 1 }),
      image({ id: 'sha256:untagged', repoTags: [], created: 1 }),
    ];
    expect(planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 0 })).toEqual([]);
  });

  it('keeps two published Verity releases per repository and removes older unused images', () => {
    const repository = 'ghcr.io/heey-global/verity/verity-server';
    const images = [
      image({
        id: 'sha256:new',
        repoDigests: [`${repository}@sha256:${'a'.repeat(64)}`],
        created: 300,
      }),
      image({
        id: 'sha256:rollback',
        repoDigests: [`${repository}@sha256:${'b'.repeat(64)}`],
        created: 200,
      }),
      image({
        id: 'sha256:old',
        repoDigests: [`${repository}@sha256:${'c'.repeat(64)}`],
        created: 100,
        size: 42,
      }),
    ];

    expect(planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 2 })).toEqual([
      { ref: 'sha256:old', imageId: 'sha256:old', size: 42 },
    ]);
  });

  it('never removes an in-use old Verity release', () => {
    const repository = 'ghcr.io/heey-global/verity/verity-sandbox';
    const images = [
      image({ id: 'sha256:new', repoTags: [`${repository}:v3`], created: 300 }),
      image({ id: 'sha256:rollback', repoTags: [`${repository}:v2`], created: 200 }),
      image({ id: 'sha256:running', repoTags: [`${repository}:v1`], created: 100 }),
    ];

    expect(
      planImageSweep({
        images,
        inUseImageIds: new Set(['sha256:running']),
        keepPerRepo: 2,
      }),
    ).toEqual([]);
  });

  it('removes only old untagged images proven to come from the Verity repository', () => {
    const source = 'https://github.com/Heey-Global/verity';
    const images = [
      image({
        id: 'sha256:old-verity',
        labels: { 'org.opencontainers.image.source': source },
        created: 1,
      }),
      image({
        id: 'sha256:new-verity',
        labels: { 'org.opencontainers.image.source': source },
        created: 99,
      }),
      image({ id: 'sha256:foreign', labels: {}, created: 1 }),
    ];

    expect(
      planImageSweep({
        images,
        inUseImageIds: new Set(),
        keepPerRepo: 2,
        now: 100_000,
        untaggedReleaseImageMinAgeMs: 2_000,
      }),
    ).toEqual([{ ref: 'sha256:old-verity', imageId: 'sha256:old-verity', size: 0 }]);
  });

  it('matches the tags the provisioner actually mints', () => {
    const tag = devcontainerImageTag('Example-Org', 'example-app', 'abcdef123456');
    const images = [
      image({ id: 'sha256:keep', repoTags: [tag], created: 200 }),
      image({
        id: 'sha256:drop',
        repoTags: [devcontainerImageTag('Example-Org', 'example-app', '0123456789ab')],
        created: 100,
      }),
    ];
    const plan = planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 1 });
    expect(tag.startsWith(DEVCONTAINER_IMAGE_PREFIX)).toBe(true);
    expect(plan.map((entry) => entry.ref)).toEqual([
      devcontainerImageTag('Example-Org', 'example-app', '0123456789ab'),
    ]);
  });

  it('breaks created-time ties deterministically so repeated passes agree', () => {
    const images = [
      image({ id: 'sha256:bbb', repoTags: ['verity-devc-acme-web:b'], created: 100 }),
      image({ id: 'sha256:aaa', repoTags: ['verity-devc-acme-web:a'], created: 100 }),
    ];
    const first = planImageSweep({ images, inUseImageIds: new Set(), keepPerRepo: 1 });
    const second = planImageSweep({
      images: [...images].reverse(),
      inUseImageIds: new Set(),
      keepPerRepo: 1,
    });
    expect(first).toEqual(second);
  });
});

describe('planVolumeSweep', () => {
  const nowMs = Date.parse('2026-07-21T12:00:00Z');

  it('sweeps anonymous volumes past the grace period', () => {
    const volumes = [volume({ name: anonName('a'), createdAt: '2026-07-01T00:00:00Z' })];
    expect(planVolumeSweep({ volumes, nowMs, minAgeMs: 60_000 })).toEqual([anonName('a')]);
  });

  it('spares a volume younger than the grace period (create/start window)', () => {
    const volumes = [volume({ name: anonName('b'), createdAt: '2026-07-21T11:59:30Z' })];
    expect(planVolumeSweep({ volumes, nowMs, minAgeMs: 60 * 60_000 })).toEqual([]);
  });

  it('refuses any volume without the daemon anonymous label', () => {
    const volumes = [
      { name: anonName('c'), labels: {}, createdAt: '2026-07-01T00:00:00Z' },
      {
        name: anonName('d'),
        labels: { 'com.example.mine': '1' },
        createdAt: '2026-07-01T00:00:00Z',
      },
    ];
    expect(planVolumeSweep({ volumes, nowMs, minAgeMs: 0 })).toEqual([]);
  });

  it('refuses a named volume even if something mislabelled it as anonymous', () => {
    const volumes = [
      volume({ name: 'verity-data', createdAt: '2026-01-01T00:00:00Z' }),
      volume({ name: 'verity_verity-db', createdAt: '2026-01-01T00:00:00Z' }),
      volume({ name: 'example-app-node-modules', createdAt: '2026-01-01T00:00:00Z' }),
      volume({ name: anonName('e').toUpperCase(), createdAt: '2026-01-01T00:00:00Z' }),
    ];
    expect(planVolumeSweep({ volumes, nowMs, minAgeMs: 0 })).toEqual([]);
  });

  it('protects volumes with an absent or unparseable createdAt', () => {
    const volumes = [
      volume({ name: anonName('f') }),
      volume({ name: anonName('0'), createdAt: 'nonsense' }),
    ];
    expect(planVolumeSweep({ volumes, nowMs, minAgeMs: 60 * 60_000 })).toEqual([]);
  });
});

describe('planBuilderVolumeSweep', () => {
  const nowMs = Date.parse('2026-07-21T12:00:00Z');
  const builder = (uuid: string): string => `buildx_buildkit_builder-${uuid}_state`;

  it('sweeps orphaned builder state volumes past the grace period', () => {
    const volumes = [
      volume({
        name: builder('4fd1fb8a-06b2'),
        labels: { 'verity.gc-owner': 'verity' },
        createdAt: '2026-07-01T00:00:00Z',
      }),
    ];
    expect(planBuilderVolumeSweep({ volumes, nowMs, minAgeMs: 60_000 })).toEqual([
      builder('4fd1fb8a-06b2'),
    ]);
  });

  it('spares a builder volume younger than the grace period', () => {
    const volumes = [volume({ name: builder('4fd1fb8a-06b2'), createdAt: '2026-07-21T11:59:30Z' })];
    expect(planBuilderVolumeSweep({ volumes, nowMs, minAgeMs: 60 * 60_000 })).toEqual([]);
  });

  it('ignores anonymous and named volumes — only builder state volumes match', () => {
    const volumes = [
      volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' }),
      volume({ name: 'verity-data', createdAt: '2026-01-01T00:00:00Z' }),
      volume({ name: 'buildx_buildkit_builder-xyz', createdAt: '2026-01-01T00:00:00Z' }), // no _state suffix
    ];
    expect(planBuilderVolumeSweep({ volumes, nowMs, minAgeMs: 0 })).toEqual([]);
  });

  it('recognizes the real buildx volume shape for a named builder node', () => {
    const name = 'buildx_buildkit_verity-ci-bounded-v100_state';
    expect(
      planBuilderVolumeSweep({
        volumes: [volume({ name, createdAt: '2026-01-01T00:00:00Z' })],
        nowMs,
        minAgeMs: 0,
      }),
    ).toEqual([name]);
  });

  it('does not overlap with planVolumeSweep on the same listing', () => {
    // Name shapes are disjoint: a volume is claimed by at most one planner.
    const volumes = [
      volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' }),
      volume({
        name: builder('4fd1fb8a-06b2'),
        labels: { 'verity.gc-owner': 'verity' },
        createdAt: '2026-01-01T00:00:00Z',
      }),
    ];
    const anon = planVolumeSweep({ volumes, nowMs, minAgeMs: 0 });
    const build = planBuilderVolumeSweep({ volumes, nowMs, minAgeMs: 0 });
    expect(anon).toEqual([anonName('a')]);
    expect(build).toEqual([builder('4fd1fb8a-06b2')]);
    expect(anon.filter((n) => build.includes(n))).toEqual([]);
  });
});

describe('planRelaySweep', () => {
  const minAgeMs = 30 * 60_000;

  it('collects the relay of a generation whose sandbox is gone, keeping the live one', () => {
    // The exact shape a control-plane restart leaves behind: generation `old`
    // survived `stop`, the recreate minted `new` beside it.
    const containers = [
      sandbox('sandbox-p1', 'p1', 'new'),
      relay('relay-new', identity('p1', 'new')),
      relay('relay-old', identity('p1', 'old')),
    ];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs })).toEqual([
      { id: 'relay-old', name: 'relay-old', projectId: 'p1', generation: 'old' },
    ]);
  });

  it('collects a superseded relay still carrying the pre-ADR-0013 component label', () => {
    // Upgrade shape: the old relay predates the rename, the recreate minted the
    // new one. The legacy label must not read as a sandbox — that would let the
    // stale relay vouch for its own generation and never be collected.
    const containers = [
      sandbox('sandbox-p1', 'p1', 'new'),
      relay('relay-new', identity('p1', 'new')),
      {
        ...relay('relay-legacy', identity('p1', 'old')),
        labels: { 'verity.component': LEGACY_RELAY_COMPONENT, ...identity('p1', 'old') },
      },
    ];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs })).toEqual([
      { id: 'relay-legacy', name: 'relay-legacy', projectId: 'p1', generation: 'old' },
    ]);
  });

  it('keeps a legacy-labelled relay whose generation a sandbox still uses', () => {
    const containers = [
      sandbox('sandbox-p1', 'p1', 'gen'),
      {
        ...relay('relay-legacy', identity('p1', 'gen')),
        labels: { 'verity.component': LEGACY_RELAY_COMPONENT, ...identity('p1', 'gen') },
      },
    ];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs })).toEqual([]);
  });

  it('keeps a relay whose sandbox exists but is stopped', () => {
    // `listContainers` is the `all=true` listing, so a stopped sandbox is still
    // present — the reconciler can restart that generation.
    const containers = [
      sandbox('sandbox-p1', 'p1', 'gen'),
      relay('relay-gen', identity('p1', 'gen')),
    ];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs })).toEqual([]);
  });

  it('scopes per project, so one project never evicts another', () => {
    const containers = [
      sandbox('sandbox-p1', 'p1', 'gen'),
      relay('relay-p1', identity('p1', 'gen')),
      relay('relay-p2', identity('p2', 'gen')), // same generation string, different project
    ];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs }).map((r) => r.id)).toEqual([
      'relay-p2',
    ]);
  });

  it('never touches a foreign container or a relay missing an identity label', () => {
    const containers = [
      { id: 'foreign', imageId: 'sha256:x', names: ['postgres'], labels: {}, created: 0 },
      relay('relay-unstamped', { 'verity.project-id': 'p1' }), // no generation
      relay('relay-unowned', { 'verity.container-generation': 'gen' }), // no project id
    ];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs })).toEqual([]);
  });

  it('respects the grace period around an in-flight provision', () => {
    // Relay up, sandbox not created yet — the provisioner may still be pulling.
    const containers = [relay('relay-young', identity('p1', 'gen'), secondsAgo(60_000))];
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs })).toEqual([]);
    expect(planRelaySweep({ containers, nowMs: NOW_MS, minAgeMs: 0 }).map((r) => r.id)).toEqual([
      'relay-young',
    ]);
  });

  it('keeps a relay this process still holds, however old it is', () => {
    // The gap neither existing guard can close, because the answer is not in the
    // listing: a provision started its relay and is still pulling the sandbox
    // image, so nothing on the daemon claims that generation. Age only makes the
    // collision unlikely — a stalled multi-GB pull outlasts any threshold — and
    // sweeping here deletes the relay the sandbox is about to be wired to.
    const ancient = relay('relay-held', identity('p1', 'gen'), secondsAgo(48 * 60 * 60_000));
    expect(
      planRelaySweep({ containers: [ancient], nowMs: NOW_MS, minAgeMs }).map((r) => r.id),
    ).toEqual(['relay-held']);
    expect(
      planRelaySweep({
        containers: [ancient],
        nowMs: NOW_MS,
        minAgeMs,
        held: [{ projectId: 'p1', containerGeneration: 'gen' }],
      }),
    ).toEqual([]);
  });

  it('holding one generation does not protect another of the same project', () => {
    // The hold is exact: a superseded relay must stay collectable while its
    // replacement is held, or a fleet that restarts daily never reclaims anything.
    const containers = [
      sandbox('sandbox-p1', 'p1', 'new'),
      relay('relay-new', identity('p1', 'new')),
      relay('relay-old', identity('p1', 'old')),
    ];
    expect(
      planRelaySweep({
        containers,
        nowMs: NOW_MS,
        minAgeMs,
        held: [{ projectId: 'p1', containerGeneration: 'new' }],
      }).map((r) => r.id),
    ).toEqual(['relay-old']);
  });

  it('skips a relay whose creation time the daemon did not report', () => {
    const ageless: DockerContainerSummary = {
      id: 'relay-ageless',
      imageId: 'sha256:relay',
      names: ['relay-ageless'],
      labels: { 'verity.component': RELAY_COMPONENT, ...identity('p1', 'gen') },
    };
    expect(planRelaySweep({ containers: [ageless], nowMs: NOW_MS, minAgeMs })).toEqual([]);
    expect(planRelaySweep({ containers: [ageless], nowMs: NOW_MS, minAgeMs: 0 })).toEqual([]);
  });
});

/** Assemble a DockerClient double plus spies over canned daemon state. */
function fakeDocker(state: {
  images?: DockerImageSummary[];
  containers?: DockerContainerSummary[];
  volumes?: DockerVolumeSummary[];
  removeImage?: (ref: string) => Promise<void>;
  removeVolume?: (name: string) => Promise<void>;
  stopContainer?: (id: string) => Promise<void>;
  removeContainer?: (id: string) => Promise<void>;
  pruneBuildCache?: (opts?: { untilHours?: number }) => Promise<number>;
}): DockerClient & {
  removedImages: string[];
  removedVolumes: string[];
  removedContainers: string[];
  stoppedContainers: string[];
  pruneCalls: Array<{ untilHours?: number } | undefined>;
} {
  const removedImages: string[] = [];
  const removedVolumes: string[] = [];
  const removedContainers: string[] = [];
  const stoppedContainers: string[] = [];
  const pruneCalls: Array<{ untilHours?: number } | undefined> = [];
  const client = {
    createContainer: () => Promise.reject(new Error('unused')),
    startContainer: () => Promise.reject(new Error('unused')),
    stopContainer: async (id: string) => {
      if (state.stopContainer) await state.stopContainer(id);
      stoppedContainers.push(id);
    },
    removeContainer: async (id: string) => {
      if (state.removeContainer) await state.removeContainer(id);
      removedContainers.push(id);
    },
    inspectContainer: () => Promise.reject(new Error('unused')),
    listImages: () => Promise.resolve(state.images ?? []),
    listContainers: () => Promise.resolve(state.containers ?? []),
    listVolumes: () => Promise.resolve(state.volumes ?? []),
    removeImage: async (ref: string) => {
      if (state.removeImage) await state.removeImage(ref);
      removedImages.push(ref);
    },
    removeVolume: async (name: string) => {
      if (state.removeVolume) await state.removeVolume(name);
      removedVolumes.push(name);
    },
    pruneBuildCache: async (opts?: { untilHours?: number }) => {
      pruneCalls.push(opts);
      return state.pruneBuildCache ? state.pruneBuildCache(opts) : 0;
    },
  } as unknown as DockerClient;
  return Object.assign(client, {
    removedImages,
    removedVolumes,
    removedContainers,
    stoppedContainers,
    pruneCalls,
  });
}

function deps(docker: DockerClient, overrides: Partial<DockerGcDeps> = {}): DockerGcDeps {
  return {
    docker,
    log: silentLog,
    now: () => Date.parse('2026-07-21T12:00:00Z'),
    freeBytes: () => Promise.resolve(500 * 1024 ** 3),
    ...overrides,
  };
}

describe('runDockerGc', () => {
  it('removes superseded images, dangling anonymous volumes, and old build cache', async () => {
    const docker = fakeDocker({
      images: [
        image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300, size: 5 }),
        image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:b'], created: 100, size: 7 }),
      ],
      containers: [],
      volumes: [volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' })],
      pruneBuildCache: () => Promise.resolve(1234),
    });
    const report = await runDockerGc(deps(docker, { policy: { keepImagesPerRepo: 1 } }));

    expect(docker.removedImages).toEqual(['verity-devc-acme-web:b']);
    expect(docker.removedVolumes).toEqual([anonName('a')]);
    expect(report).toMatchObject({
      imagesRemoved: ['verity-devc-acme-web:b'],
      estimatedImageBytes: 7,
      volumesRemoved: 1,
      buildCacheBytes: 1234,
      lowDisk: false,
      errors: [],
    });
  });

  it('sweeps orphaned builder state volumes alongside anonymous ones from one listing', async () => {
    const builderVol = 'buildx_buildkit_builder-4fd1fb8a-06b2_state';
    const docker = fakeDocker({
      volumes: [
        volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' }),
        volume({
          name: builderVol,
          labels: { 'verity.gc-owner': 'verity' },
          createdAt: '2026-01-01T00:00:00Z',
        }),
      ],
    });
    const report = await runDockerGc(deps(docker));

    expect(docker.removedVolumes.sort()).toEqual([builderVol, anonName('a')].sort());
    expect(report.volumesRemoved).toBe(1);
    expect(report.builderVolumesRemoved).toBe(1);
  });

  it('leaves builder volumes alone when sweepOrphanedBuilderVolumes is off', async () => {
    const builderVol = 'buildx_buildkit_builder-4fd1fb8a-06b2_state';
    const docker = fakeDocker({
      volumes: [volume({ name: builderVol, createdAt: '2026-01-01T00:00:00Z' })],
    });
    const report = await runDockerGc(
      deps(docker, { policy: { sweepOrphanedBuilderVolumes: false } }),
    );

    expect(docker.removedVolumes).toEqual([]);
    expect(report.builderVolumesRemoved).toBe(0);
  });

  it('keeps the configured volume grace under disk pressure', async () => {
    const docker = fakeDocker({
      images: [
        image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
        image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:b'], created: 100 }),
      ],
      // Minted seconds ago — spared by the normal policy, swept under pressure.
      volumes: [volume({ name: anonName('a'), createdAt: '2026-07-21T11:59:59Z' })],
    });
    const report = await runDockerGc(
      deps(docker, {
        freeBytes: () => Promise.resolve(1 * 1024 ** 3),
        policy: { keepImagesPerRepo: 2, lowDiskFreeBytes: 40 * 1024 ** 3 },
      }),
    );

    expect(report.lowDisk).toBe(true);
    expect(docker.removedImages).toEqual(['verity-devc-acme-web:b']);
    expect(docker.removedVolumes).toEqual([]);
  });

  // Observed: a pass reported lowDisk and removed nothing, because stopped-
  // container retirement never learned about the pressure and kept every
  // superseded sandbox for its full day.
  it.each([
    [1, true],
    [500, false],
  ])('tells container retirement whether the disk is low (%i GiB free)', async (free, low) => {
    const retireContainers = vi.fn<NonNullable<DockerGcDeps['retireContainers']>>(async () => ({
      removed: [],
      errors: [],
    }));
    const report = await runDockerGc(
      deps(fakeDocker({}), {
        retireContainers,
        freeBytes: () => Promise.resolve(free * 1024 ** 3),
        policy: { lowDiskFreeBytes: 40 * 1024 ** 3 },
      }),
    );
    expect(report.lowDisk).toBe(low);
    expect(retireContainers).toHaveBeenCalledWith(low);
  });

  it('skips a resource that fails and still sweeps the rest', async () => {
    const docker = fakeDocker({
      images: [
        image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
        image({ id: 'sha256:busy', repoTags: ['verity-devc-acme-web:b'], created: 200 }),
        image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:c'], created: 100 }),
      ],
      volumes: [volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' })],
      removeImage: (ref) =>
        ref === 'verity-devc-acme-web:b'
          ? Promise.reject(new Error('conflict: image is in use'))
          : Promise.resolve(),
    });
    const report = await runDockerGc(deps(docker, { policy: { keepImagesPerRepo: 1 } }));

    expect(report.imagesRemoved).toEqual(['verity-devc-acme-web:c']);
    expect(report.volumesRemoved).toBe(1);
    expect(report.errors).toEqual([
      { resource: 'image verity-devc-acme-web:b', message: 'conflict: image is in use' },
    ]);
  });

  // The audit trail must not claim a removal Docker refused.
  it('reports only the project images it actually removed', async () => {
    const docker = fakeDocker({
      images: [
        image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
        image({ id: 'sha256:busy', repoTags: ['verity-devc-acme-web:b'], created: 200 }),
        image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:c'], created: 100 }),
      ],
      removeImage: (ref) =>
        ref === 'verity-devc-acme-web:b'
          ? Promise.reject(new Error('conflict: image is in use'))
          : Promise.resolve(),
    });
    const removed: { ref: string; imageId: string }[] = [];
    await runDockerGc({
      ...deps(docker, { policy: { keepImagesPerRepo: 1 } }),
      onProjectImageRemoved: async (image) => void removed.push(image),
    });
    expect(removed).toEqual([{ ref: 'verity-devc-acme-web:c', imageId: 'sha256:old' }]);
  });

  it('does not sweep images at all when the in-use set cannot be read', async () => {
    // Without listContainers there is no way to know which image a live sandbox
    // runs on, so the image step must abstain rather than guess.
    const docker = fakeDocker({
      images: [
        image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
        image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:b'], created: 100 }),
      ],
      volumes: [volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' })],
    });
    const blind = { ...docker, listContainers: undefined } as unknown as DockerClient;
    const report = await runDockerGc(deps(blind, { policy: { keepImagesPerRepo: 1 } }));

    expect(report.imagesRemoved).toEqual([]);
    expect(report.volumesRemoved).toBe(1);
  });

  it('converts the build-cache max age into the daemon until filter', async () => {
    const docker = fakeDocker({});
    await runDockerGc(deps(docker, { policy: { buildCacheMaxAgeMs: 7 * 24 * 3_600_000 } }));
    expect(docker.pruneCalls).toEqual([{ untilHours: 168 }]);
  });

  it('drops all unused build cache under disk pressure, not just cache past the max age', async () => {
    // A day of builds is all younger than the max age, so the age cutoff spared
    // exactly the cache that filled the disk.
    const docker = fakeDocker({});
    const report = await runDockerGc(
      deps(docker, {
        freeBytes: () => Promise.resolve(1 * 1024 ** 3),
        policy: { lowDiskFreeBytes: 40 * 1024 ** 3 },
      }),
    );
    expect(report.lowDisk).toBe(true);
    expect(docker.pruneCalls).toEqual([{}]);
  });

  it('skips the build-cache step when no max age is configured', async () => {
    const docker = fakeDocker({});
    await runDockerGc(deps(docker, { policy: { buildCacheMaxAgeMs: undefined } }));
    expect(docker.pruneCalls).toEqual([]);
  });

  it('runs the normal policy when free space cannot be probed', async () => {
    const docker = fakeDocker({
      images: [
        image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300 }),
        image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:b'], created: 100 }),
      ],
    });
    const report = await runDockerGc(
      deps(docker, {
        freeBytes: () => Promise.resolve(undefined),
        policy: { keepImagesPerRepo: 2 },
      }),
    );
    expect(report.lowDisk).toBe(false);
    expect(report.imagesRemoved).toEqual([]);
  });
});

describe('runDockerGc relay sweep', () => {
  it('stops and removes a superseded relay, and reports it', async () => {
    const docker = fakeDocker({
      containers: [
        sandbox('sandbox-p1', 'p1', 'new'),
        relay('relay-new', identity('p1', 'new')),
        relay('relay-old', identity('p1', 'old')),
      ],
    });
    const report = await runDockerGc(deps(docker));

    expect(docker.stoppedContainers).toEqual(['relay-old']);
    expect(docker.removedContainers).toEqual(['relay-old']);
    expect(report.relaysRemoved).toEqual(['relay-old']);
    expect(report.errors).toEqual([]);
  });

  it('spares a relay a provision starts holding after the plan was built', async () => {
    // The plan is computed once, the removals follow one by one. The hold is taken
    // here strictly BETWEEN two removals, so the plan-time check cannot have seen
    // it — only the per-removal re-read spares `relay-b`. Re-listing containers
    // would not help either: a provision that has not created its sandbox yet is
    // invisible in the listing.
    const held: Array<{ projectId: string; containerGeneration: string }> = [];
    const docker = fakeDocker({
      containers: [
        relay('relay-a', identity('p1', 'old')),
        relay('relay-b', identity('p2', 'old')),
      ],
      removeContainer: (id) => {
        if (id === 'relay-a') held.push({ projectId: 'p2', containerGeneration: 'old' });
        return Promise.resolve();
      },
    });
    const report = await runDockerGc(deps(docker, { heldRelays: () => held }));

    expect(docker.removedContainers).toEqual(['relay-a']);
    expect(report.relaysRemoved).toEqual(['relay-a']);
    expect(report.errors).toEqual([]);
  });

  it('leaves relays alone when the policy disables the sweep', async () => {
    const docker = fakeDocker({
      containers: [relay('relay-old', identity('p1', 'old'))],
    });
    const report = await runDockerGc(deps(docker, { policy: { sweepSupersededRelays: false } }));

    expect(docker.removedContainers).toEqual([]);
    expect(report.relaysRemoved).toEqual([]);
  });

  it('revalidates that no matching sandbox appeared before removing a relay', async () => {
    const oldRelay = relay('relay-old', identity('p1', 'old'));
    const docker = fakeDocker({ containers: [oldRelay] });
    const listContainers = vi.spyOn(docker, 'listContainers');
    listContainers
      .mockResolvedValueOnce([oldRelay])
      .mockResolvedValueOnce([oldRelay])
      .mockResolvedValueOnce([oldRelay, sandbox('sandbox-old', 'p1', 'old')]);

    const report = await runDockerGc(deps(docker));

    expect(docker.stoppedContainers).toEqual([]);
    expect(docker.removedContainers).toEqual([]);
    expect(report.relaysRemoved).toEqual([]);
  });

  it('still removes an already-stopped relay when stopping it fails', async () => {
    const docker = fakeDocker({
      containers: [relay('relay-old', identity('p1', 'old'))],
      stopContainer: () => Promise.reject(new Error('container is not running')),
    });
    const report = await runDockerGc(deps(docker));

    expect(docker.removedContainers).toEqual(['relay-old']);
    expect(report.relaysRemoved).toEqual(['relay-old']);
    expect(report.errors).toEqual([]);
  });

  it('treats a relay disappearing before removal as already collected', async () => {
    const docker = fakeDocker({
      containers: [relay('relay-old', identity('p1', 'old'))],
      removeContainer: () =>
        Promise.reject(
          new DockerError({
            kind: 'container_not_found',
            id: 'relay-old',
          }),
        ),
    });
    const report = await runDockerGc(deps(docker));

    expect(report.relaysRemoved).toEqual(['relay-old']);
    expect(report.errors).toEqual([]);
  });

  it('skips a relay whose removal fails and keeps sweeping the rest', async () => {
    const docker = fakeDocker({
      containers: [
        relay('relay-a', identity('p1', 'old')),
        relay('relay-b', identity('p2', 'old')),
      ],
      removeContainer: (id) =>
        id === 'relay-a' ? Promise.reject(new Error('daemon busy')) : Promise.resolve(),
    });
    const report = await runDockerGc(deps(docker));

    expect(report.relaysRemoved).toEqual(['relay-b']);
    expect(report.errors).toEqual([{ resource: 'relay relay-a', message: 'daemon busy' }]);
  });
});

describe('startDockerGcScheduler', () => {
  it('runs a delayed boot pass and reschedules, and stop() cancels it', async () => {
    vi.useFakeTimers();
    try {
      const docker = fakeDocker({
        volumes: [volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' })],
      });
      const scheduler = startDockerGcScheduler(deps(docker));

      expect(docker.removedVolumes).toEqual([]);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(docker.removedVolumes).toEqual([anonName('a')]);

      scheduler.stop();
      // A full day later the cancelled timer must not fire another pass.
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      expect(docker.removedVolumes).toEqual([anonName('a')]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs an extra pass when free space drops below the threshold between daily passes', async () => {
    // Only the 04:00 and boot passes used to run, so a busy day filled the disk
    // with nothing looking at free space in between.
    vi.useFakeTimers();
    // Keep this interval-only scenario away from the daily 04:00 pass.
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    try {
      let free = 500 * 1024 ** 3;
      const docker = fakeDocker({});
      const scheduler = startDockerGcScheduler(
        deps(docker, {
          now: () => Date.now(),
          freeBytes: () => Promise.resolve(free),
          policy: { lowDiskFreeBytes: 40 * 1024 ** 3 },
        }),
      );
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(docker.pruneCalls).toHaveLength(1); // boot pass

      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(docker.pruneCalls).toHaveLength(1); // plenty of space: nothing extra

      free = 5 * 1024 ** 3;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(docker.pruneCalls).toHaveLength(2);
      expect(docker.pruneCalls.at(-1)).toEqual({}); // and it drops all unused cache

      // A disk the pass cannot relieve must not keep the daemon busy.
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(docker.pruneCalls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(docker.pruneCalls).toHaveLength(3);

      scheduler.stop();
      await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
      expect(docker.pruneCalls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  // A low-disk warning that named only free space could not say whether any
  // pass would ever relieve the disk.
  it('names what the data volume holds in the low-disk warning', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    try {
      const warn = vi.fn();
      const scheduler = startDockerGcScheduler(
        deps(fakeDocker({}), {
          log: { ...silentLog, warn } as unknown as DockerGcDeps['log'],
          now: () => Date.now(),
          freeBytes: () => Promise.resolve(5 * 1024 ** 3),
          policy: { lowDiskFreeBytes: 40 * 1024 ** 3 },
          describeCapacity: () => ' Data volume as of then: 1.0 GiB regenerable.',
        }),
      );
      // Boot pass at 5 minutes; the probe may run again 30 minutes after it.
      await vi.advanceTimersByTimeAsync(45 * 60_000);
      scheduler.stop();
      expect(warn).toHaveBeenCalledWith(
        { freeBytes: 5 * 1024 ** 3, capacity: 'Data volume as of then: 1.0 GiB regenerable.' },
        'docker gc running early: free disk space is low',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes runOnce as a timer-free seam', async () => {
    vi.useFakeTimers();
    try {
      const docker = fakeDocker({
        volumes: [volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' })],
      });
      const scheduler = startDockerGcScheduler(deps(docker));
      const report = await scheduler.runOnce();
      scheduler.stop();
      expect(report.volumesRemoved).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DEFAULT_DOCKER_GC_POLICY', () => {
  it('keeps more than one generation so an in-flight provision still hits cache', () => {
    expect(DEFAULT_DOCKER_GC_POLICY.keepImagesPerRepo).toBeGreaterThan(1);
    expect(DEFAULT_DOCKER_GC_POLICY.lowDiskKeepImagesPerRepo).toBeGreaterThanOrEqual(1);
  });

  it('keeps a rollback release and gives untagged releases an age grace period', () => {
    expect(DEFAULT_DOCKER_GC_POLICY.keepReleaseImagesPerRepo).toBeGreaterThan(1);
    expect(DEFAULT_DOCKER_GC_POLICY.untaggedReleaseImageMinAgeMs).toBeGreaterThan(0);
  });

  it('sweeps superseded relays by default, behind a grace period', () => {
    expect(DEFAULT_DOCKER_GC_POLICY.sweepSupersededRelays).toBe(true);
    expect(DEFAULT_DOCKER_GC_POLICY.relayMinAgeMs).toBeGreaterThan(0);
  });
});

it('coalesces admission and scheduled reclamation entrypoints', async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const beforeSweep = vi.fn(() => wait);
  const scheduler = startDockerGcScheduler(deps(fakeDocker({}), { beforeSweep }));
  try {
    const first = scheduler.runOnce();
    const second = scheduler.runOnce();
    release();
    expect(await first).toBe(await second);
    expect(beforeSweep).toHaveBeenCalledOnce();
  } finally {
    scheduler.stop();
  }
});

// Observed: a build waiting for storage ran the full maintenance pass, whose
// runner-cache and session-worktree steps alone outlasted the build's deadline,
// so the steps that free build capacity never ran in time and every retry
// started the same slow pass again.
it('frees build capacity without waiting for a stalled maintenance pass', async () => {
  const beforeSweep = vi.fn(() => new Promise<void>(() => {}));
  const retireContainers = vi.fn(async () => ({ removed: [], errors: [] }));
  const docker = fakeDocker({
    images: [
      image({ id: 'sha256:new', repoTags: ['verity-devc-acme-web:a'], created: 300, size: 5 }),
      image({ id: 'sha256:old', repoTags: ['verity-devc-acme-web:b'], created: 100, size: 7 }),
    ],
    containers: [],
    volumes: [volume({ name: anonName('a'), createdAt: '2026-01-01T00:00:00Z' })],
    pruneBuildCache: () => Promise.resolve(1234),
  });
  const scheduler = startDockerGcScheduler(
    deps(docker, { beforeSweep, retireContainers, policy: { keepImagesPerRepo: 1 } }),
  );
  try {
    void scheduler.runOnce();
    const first = scheduler.reclaimBuildCapacity();
    const joined = scheduler.reclaimBuildCapacity();
    expect(joined).toBe(first);
    const report = await first;
    expect(docker.removedImages).toEqual(['verity-devc-acme-web:b']);
    expect(report.buildCacheBytes).toBe(1234);
    // Full retirement, worktree, relay and volume maintenance remain outside capacity passes.
    expect(beforeSweep).toHaveBeenCalledOnce();
    expect(retireContainers).not.toHaveBeenCalled();
    expect(docker.removedVolumes).toEqual([]);
    // A build that asks again after the pass ended gets a fresh pass, not a stale one.
    const again = scheduler.reclaimBuildCapacity();
    expect(again).not.toBe(first);
    await again;
  } finally {
    scheduler.stop();
  }
});

it('describes what a build-capacity pass freed and what stopped containers keep', () => {
  const report = {
    imagesRemoved: ['a'],
    estimatedImageBytes: 9 * 1024 ** 3,
    buildCacheBytes: 0,
    stoppedContainerPins: { images: 6, containers: 29, estimatedBytes: 35 * 1024 ** 3 },
  } as DockerGcReport;
  expect(describeBuildCapacityReclamation(report)).toBe(
    'Reclamation removed 0 container(s) and 1 image(s) (9.0 GiB apparent upper bound; exclusive layer bytes unavailable), ' +
      'plus 0.0 GiB of build cache. Protected: 35.0 GiB apparent image bytes pinned by 29 stopped container(s).',
  );
});

it('reports unique managed image pins from stopped containers without counting foreign images', async () => {
  const docker = fakeDocker({
    images: [
      image({ id: 'old', repoTags: ['verity-devc-org-repo:old'], size: 123 }),
      image({ id: 'foreign', repoTags: ['postgres:18'], size: 900 }),
    ],
    containers: [
      { id: 'one', imageId: 'old', state: 'exited' },
      { id: 'two', imageId: 'old', state: 'created' },
      { id: 'db', imageId: 'foreign', state: 'exited' },
    ],
  });
  const report = await runDockerGc(deps(docker));
  expect(report.stoppedContainerPins).toEqual({
    images: 1,
    containers: 2,
    estimatedBytes: 123,
    // The project's newest image is kept with or without its stopped container.
    reclaimableBytes: 0,
  });
  expect(report.keptImageReasons[0]?.containers).toEqual(['one', 'two']);
});

// Observed: 24 GB "pinned" read as space the pass failed to free, although most
// of it was each project's current image, which retention keeps regardless.
it('separates superseded pinned images from current ones', async () => {
  const docker = fakeDocker({
    images: [
      image({ id: 'new', repoTags: ['verity-devc-org-repo:new'], created: 300, size: 10 }),
      image({ id: 'old', repoTags: ['verity-devc-org-repo:old'], created: 100, size: 7 }),
      image({ id: 'solo', repoTags: ['verity-devc-org-other:a'], created: 100, size: 5 }),
    ],
    containers: [
      { id: 'stale', imageId: 'old', state: 'exited' },
      { id: 'current', imageId: 'solo', state: 'exited' },
      { id: 'live', imageId: 'new', state: 'running' },
    ],
  });
  const report = await runDockerGc(deps(docker, { policy: { keepImagesPerRepo: 1 } }));
  expect(report.stoppedContainerPins).toMatchObject({ estimatedBytes: 12, reclaimableBytes: 7 });
  expect(docker.removedImages).toEqual([]);
});

it('retires cache helpers before capacity image inventory without full maintenance', async () => {
  const state = {
    images: [
      image({ id: 'new', repoTags: ['verity-devc-example:a'], created: 200 }),
      image({ id: 'old', repoTags: ['verity-devc-example:b'], created: 100 }),
    ],
    containers: [{ id: 'helper', imageId: 'old', state: 'exited', labels: {} }],
  };
  const docker = fakeDocker(state);
  const retireCacheHelpers = vi.fn(async () => {
    state.containers = [];
    return { removed: ['helper'], errors: [] };
  });
  const beforeSweep = vi.fn(async () => {});
  const retireContainers = vi.fn(async () => ({ removed: [], errors: [] }));
  const scheduler = startDockerGcScheduler(
    deps(docker, {
      retireCacheHelpers,
      beforeSweep,
      retireContainers,
      policy: { keepImagesPerRepo: 1 },
    }),
  );
  try {
    const report = await scheduler.reclaimBuildCapacity();
    expect(retireCacheHelpers).toHaveBeenCalledOnce();
    expect(docker.removedImages).toEqual(['verity-devc-example:b']);
    expect(report.containersRemoved).toEqual(['helper']);
    expect(beforeSweep).not.toHaveBeenCalled();
    expect(retireContainers).not.toHaveBeenCalled();
  } finally {
    scheduler.stop();
  }
});

it('retires policy-approved stopped containers before planning capacity images', async () => {
  const state = {
    images: [
      image({ id: 'new', repoTags: ['verity-devc-example:new'], created: 200 }),
      image({ id: 'old', repoTags: ['verity-devc-example:old'], created: 100, size: 100 }),
    ],
    containers: [{ id: 'stopped', imageId: 'old', state: 'exited' }],
  };
  const docker = fakeDocker(state);
  docker.removeImage = async () => {
    state.images = state.images.filter((image) => image.id !== 'old');
  };
  docker.imageDiskUsage = async () =>
    new Map([
      ['new', 20],
      ['old', 30],
    ]);
  const retirement = vi.fn(async () => {
    state.containers = [];
    return {
      removed: ['stopped'],
      errors: [],
      retained: [{ name: 'protected', reason: 'Grace period' }],
    };
  });
  const report = await runDockerGc(
    deps(docker, { retireCapacityContainers: retirement, policy: { keepImagesPerRepo: 1 } }),
    'build-capacity',
  );
  expect(retirement).toHaveBeenCalledOnce();
  expect(report.containersRemoved).toEqual(['stopped']);
  expect(report.imagesRemoved).toEqual(['verity-devc-example:old']);
  expect(report.exclusiveImageLayerBytes).toBe(30);
  expect(report.estimatedImageBytes).toBe(100);
  expect(report.measuredFreeBytesDelta).toBe(0);
  expect(describeBuildCapacityReclamation(report)).toContain('Retained: Grace period');
});

it('does not count image layers when removing a reference only untags it', async () => {
  const state = {
    images: [
      image({ id: 'new', repoTags: ['verity-devc-example:new'], created: 200 }),
      image({
        id: 'old',
        repoTags: ['verity-devc-example:old', 'retained:stable'],
        created: 100,
        size: 100,
      }),
    ],
  };
  const docker = fakeDocker(state);
  docker.imageDiskUsage = async () => new Map([['old', 30]]);
  const report = await runDockerGc(
    deps(docker, { policy: { keepImagesPerRepo: 1 } }),
    'build-capacity',
  );
  expect(report.imagesRemoved).toContain('verity-devc-example:old');
  expect(report.exclusiveImageLayerBytes).toBe(0);
});

it('keeps removal notifications when post-removal measurement is unavailable', async () => {
  const docker = fakeDocker({
    images: [
      image({ id: 'new', repoTags: ['verity-devc-example:new'], created: 200 }),
      image({ id: 'old', repoTags: ['verity-devc-example:old'], created: 100 }),
    ],
  });
  docker.imageDiskUsage = async () => new Map([['old', 30]]);
  const list = docker.listImages!.bind(docker);
  let reads = 0;
  docker.listImages = async () => {
    if (reads++ > 0) throw new Error('measurement unavailable');
    return list();
  };
  const onProjectImageRemoved = vi.fn(async () => {});
  const report = await runDockerGc(
    deps(docker, { onProjectImageRemoved, policy: { keepImagesPerRepo: 1 } }),
    'build-capacity',
  );
  expect(report.exclusiveImageLayerBytes).toBeUndefined();
  expect(onProjectImageRemoved).toHaveBeenCalledWith({
    ref: 'verity-devc-example:old',
    imageId: 'old',
  });
});

// Under disk pressure two server and three sandbox generations no container
// used stayed on disk (~9 GB each), and the pass reported one error with no
// detail, so nothing about why it freed nothing was visible from outside.
describe('low-disk release retention and diagnostics', () => {
  const repository = 'ghcr.io/heey-global/verity/verity-server';
  const releases = () => [
    image({
      id: 'sha256:v3',
      repoDigests: [`${repository}@sha256:${'a'.repeat(64)}`],
      created: 300,
    }),
    image({
      id: 'sha256:v2',
      repoDigests: [`${repository}@sha256:${'b'.repeat(64)}`],
      created: 200,
    }),
    image({
      id: 'sha256:v1',
      repoDigests: [`${repository}@sha256:${'c'.repeat(64)}`],
      created: 100,
    }),
    image({
      id: 'sha256:c1',
      repoDigests: [`ghcr.io/heey-global/verity/verity-preview-connector@sha256:${'d'.repeat(64)}`],
      created: 100,
    }),
    image({
      id: 'sha256:c2',
      repoDigests: [`ghcr.io/heey-global/verity/verity-preview-connector@sha256:${'e'.repeat(64)}`],
      created: 200,
    }),
    image({
      id: 'sha256:c3',
      repoDigests: [`ghcr.io/heey-global/verity/verity-preview-connector@sha256:${'f'.repeat(64)}`],
      created: 300,
    }),
  ];
  it('keeps one unused release generation under disk pressure, never an in-use one', async () => {
    const docker = fakeDocker({
      images: releases(),
      containers: [{ id: 'server', imageId: 'sha256:v2', state: 'running' }],
    });
    await runDockerGc(deps(docker, { freeBytes: () => Promise.resolve(1024 ** 3) }));
    expect(docker.removedImages.sort()).toEqual(['sha256:c1', 'sha256:c2', 'sha256:v1']);
  });
  it('keeps the rollback generation with free space', async () => {
    const docker = fakeDocker({ images: releases(), containers: [] });
    await runDockerGc(deps(docker));
    expect(docker.removedImages.sort()).toEqual(['sha256:c1', 'sha256:v1']);
  });
  it('exposes bounded error details and what each category freed', async () => {
    const docker = fakeDocker({
      images: releases(),
      containers: [],
      removeImage: (ref) =>
        ref === 'sha256:v1'
          ? Promise.reject(new Error('conflict: see https://u:ghp_secret@ghcr.io/x'))
          : Promise.resolve(),
      pruneBuildCache: () => Promise.resolve(1234),
    });
    const diagnostics = dockerGcDiagnostics(await runDockerGc(deps(docker)));
    expect(diagnostics.errors).toBe(1);
    expect(diagnostics.errorDetails).toEqual([
      { resource: 'image sha256:v1', message: 'conflict: see https://[redacted]@ghcr.io/x' },
    ]);
    expect(diagnostics.freed).toMatchObject({ buildCacheBytes: 1234, volumesRemoved: 0 });
  });
});

describe('a refused build as explicit capacity pressure', () => {
  const generations = () => ({
    images: [
      image({ id: 'newest', repoTags: ['verity-devc-example:c'], created: 300 }),
      image({ id: 'previous', repoTags: ['verity-devc-example:b'], created: 200 }),
      image({ id: 'oldest', repoTags: ['verity-devc-example:a'], created: 100 }),
    ],
  });

  it('applies the low-disk retention although free space is above the periodic threshold', async () => {
    // 500 GiB free: far above the 40 GiB threshold of the periodic pass. A build
    // that was just refused needs more than is free, whatever that threshold says.
    const scheduled = await runDockerGc(deps(fakeDocker(generations())));
    expect(scheduled.lowDisk).toBe(false);
    expect(scheduled.imagesRemoved).toEqual(['verity-devc-example:a']);

    const refused = await runDockerGc(deps(fakeDocker(generations())), 'build-capacity');
    // The measurement itself is reported as it is; only the retention changes.
    expect(refused.lowDisk).toBe(false);
    expect([...refused.imagesRemoved].sort()).toEqual([
      'verity-devc-example:a',
      'verity-devc-example:b',
    ]);
  });

  it('prunes the whole unused build cache instead of only entries past the age limit', async () => {
    const calls: Array<{ untilHours?: number } | undefined> = [];
    const prune = (opts?: { untilHours?: number }) => {
      calls.push(opts);
      return Promise.resolve(0);
    };
    await runDockerGc(deps(fakeDocker({ images: [], pruneBuildCache: prune })));
    await runDockerGc(deps(fakeDocker({ images: [], pruneBuildCache: prune })), 'build-capacity');
    expect(calls).toEqual([{ untilHours: 72 }, {}]);
  });

  it('keeps an image a stopped container still needs for its wake', async () => {
    const state = {
      ...generations(),
      containers: [{ id: 'sleeping', imageId: 'previous', state: 'exited' }],
    };
    const report = await runDockerGc(deps(fakeDocker(state)), 'build-capacity');
    expect(report.imagesRemoved).toEqual(['verity-devc-example:a']);
    expect(report.stoppedContainerPins.containers).toBe(1);
  });
});
