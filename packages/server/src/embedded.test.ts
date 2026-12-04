import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ProjectRecord } from '@verity/store';
import { type Backend } from '@verity/session';
// The published toolkit Feature default, named rather than restated: what these
// tests assert is that the fallback PATH is taken, not which version it lands on.
// A restated tag kept passing while the ref it copied went dead.
import { DEFAULT_TOOLKIT_FEATURE_FALLBACK } from './sandbox-artifacts.js';

import {
  branchRenameAppliesToSession,
  candidateRunnerProjectIds,
  acpSupervisorWiringRefusal,
  parseByteSize,
  parseSwapSize,
  parseCpuCores,
  parseDefaultOnFlag,
  parseNonNegativeInt,
  parsePort,
  parsePushEnabled,
  refreshProjectGitHubToken,
  createProjectWorktreeFactory,
  readBundledDevcontainerFeature,
  publishedDevcontainerFeatureRef,
  resolveToolkitFeatureRef,
  toolkitFeatureRefIsConfigured,
  normalizeFeatureTag,
  devcontainerBuildOptionsForDockerBaseUrl,
  devcontainerProvisionerOptionsForDockerBaseUrl,
  resolveInstallationListToken,
  resolveRepoWorktreeFetchAuthHeader,
  materializeControlPlaneAgentEnv,
  createProjectTurnPreparationSerializer,
  startClaudeCredentialSync,
  withControlPlaneAgentCredentials,
  prepareControlPlaneRunnerForTurn,
} from './embedded.js';
import type { GitRunner } from './worktree.js';

describe('control-plane Runner turn repair', () => {
  it('publishes and awaits identity before checking the supervisor socket', async () => {
    const order: string[] = [];
    const available = await prepareControlPlaneRunnerForTurn({
      enabled: true,
      dataVolumeRoot: '/srv/verity',
      refreshIdentity: async () => {
        order.push('publish');
      },
      awaitIdentity: async () => {
        order.push('acknowledge');
      },
      socketExists: (path) => {
        order.push(`socket:${path}`);
        return true;
      },
    });

    expect(available).toBe(true);
    expect(order).toEqual([
      'publish',
      'acknowledge',
      'socket:/srv/verity/runners/verity-control/supervisor.sock',
    ]);
  });

  it('does not publish identity when the dedicated Runner is disabled', async () => {
    const refreshIdentity = vi.fn(async () => undefined);

    await expect(
      prepareControlPlaneRunnerForTurn({
        enabled: false,
        dataVolumeRoot: '/srv/verity',
        refreshIdentity,
      }),
    ).resolves.toBe(false);
    expect(refreshIdentity).not.toHaveBeenCalled();
  });
});

describe('project turn preparation admission', () => {
  const backend: Backend = {
    run: vi.fn(async () => ({ sessionId: 's', exitCode: 0, stderr: '', aborted: false })),
  };

  it('serializes foreground preparation and exposes every queued session', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const serialize = createProjectTurnPreparationSerializer({
      waitForRepair: async () => undefined,
      repairInFlight: () => false,
      wrapBackground: (_projectId, selected) => selected,
    });
    let firstWaiters: ReadonlySet<string> | undefined;
    let secondStarted = false;
    const first = serialize('p', 'first', true, async (waiters) => {
      firstWaiters = waiters;
      await firstGate;
      return backend;
    });
    const second = serialize('p', 'second', true, async () => {
      secondStarted = true;
      return backend;
    });
    await vi.waitFor(() => expect(firstWaiters).toBeDefined());
    expect(firstWaiters).toEqual(new Set(['first', 'second']));
    expect(secondStarted).toBe(false);

    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toEqual([backend, backend]);
    expect(secondStarted).toBe(true);
  });

  it('releases the queue when repair admission rejects', async () => {
    let admissions = 0;
    const serialize = createProjectTurnPreparationSerializer({
      waitForRepair: async () => {
        admissions += 1;
        if (admissions === 1) throw new Error('admission failed');
      },
      repairInFlight: () => false,
      wrapBackground: (_projectId, selected) => selected,
    });

    await expect(serialize('p', 'first', true, async () => backend)).rejects.toThrow(
      /admission failed/,
    );
    await expect(serialize('p', 'second', true, async () => backend)).resolves.toBe(backend);
  });

  it('fails background resolution fast while foreground preparation is active', async () => {
    let releaseForeground!: () => void;
    const foregroundGate = new Promise<void>((resolve) => {
      releaseForeground = resolve;
    });
    const wrapBackground = vi.fn((_projectId: string, selected: Backend) => selected);
    const serialize = createProjectTurnPreparationSerializer({
      waitForRepair: async () => undefined,
      repairInFlight: () => false,
      wrapBackground,
    });
    const foreground = serialize('p', 'foreground', true, async () => {
      await foregroundGate;
      return backend;
    });

    await expect(serialize('p', 'background', false, async () => backend)).rejects.toThrow(
      /preparation is already in progress/,
    );
    releaseForeground();
    await foreground;
    await expect(serialize('p', 'background', false, async () => backend)).resolves.toBe(backend);
    expect(wrapBackground).toHaveBeenCalledWith('p', backend);
  });
});
function sampleAppProject(): ProjectRecord {
  return {
    id: 'p-sample-app',
    name: 'Fixture project',
    owner: 'Heey-Global',
    repo: 'Deep-OCR',
    containerName: 'dev-example-org--sample-app',
    state: 'active',
    imageRef: null,
    provisionError: null,
    provisionWarning: null,
    hiddenAt: null,
    latestReleaseTag: null,
    latestReleaseName: null,
    latestReleaseUrl: null,
    latestReleasePublishedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    stateChangedAt: new Date(0),
  };
}

describe('branchRenameAppliesToSession', () => {
  it('withholds the auto branch rename from control-plane sessions', async () => {
    // Their worktree is a plain host directory, so `git rev-parse` there throws and
    // the failure used to reach the operator as an aborted turn.
    await expect(
      branchRenameAppliesToSession({ projectId: 'verity-control' }, async () => ({
        ...sampleAppProject(),
        id: 'verity-control',
        kind: 'control_plane',
      })),
    ).resolves.toBe(false);
  });

  it('still renames for ordinary project and project-less sessions', async () => {
    await expect(
      branchRenameAppliesToSession({ projectId: 'p-sample-app' }, async () => sampleAppProject()),
    ).resolves.toBe(true);
    await expect(
      branchRenameAppliesToSession({ projectId: null }, () => {
        throw new Error('must not look up a project for a project-less session');
      }),
    ).resolves.toBe(true);
  });

  it('renames when the project row is gone (unknown is not control plane)', async () => {
    await expect(
      branchRenameAppliesToSession({ projectId: 'vanished' }, async () => undefined),
    ).resolves.toBe(true);
  });
});

describe('resolveInstallationListToken', () => {
  it('uses the DB-backed GitHub App token', async () => {
    await expect(resolveInstallationListToken(async () => 'db-installation-token')).resolves.toBe(
      'db-installation-token',
    );
  });
});

describe('resolveRepoWorktreeFetchAuthHeader', () => {
  const b64 = (token: string): string =>
    Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');

  it('uses a DB-backed GitHub App token for the repo refresh fetch', async () => {
    const seen: Array<{ owner: string; repo: string }> = [];

    await expect(
      resolveRepoWorktreeFetchAuthHeader(
        async () => ({ owner: 'Heey-Global', repo: 'Verity' }),
        async (repo) => {
          seen.push(repo);
          return 'db-repo-token';
        },
      ),
    ).resolves.toBe(`Authorization: Basic ${b64('db-repo-token')}`);

    expect(seen).toEqual([{ owner: 'Heey-Global', repo: 'Verity' }]);
  });

  it('omits the auth header when the DB-backed mint is unavailable', async () => {
    await expect(
      resolveRepoWorktreeFetchAuthHeader(
        async () => ({ owner: 'Heey-Global', repo: 'Verity' }),
        async () => undefined,
      ),
    ).resolves.toBeUndefined();
  });

  it('omits the auth header when no repo identity exists', async () => {
    await expect(
      resolveRepoWorktreeFetchAuthHeader(
        async () => null,
        async () => 'unused',
      ),
    ).resolves.toBeUndefined();
  });
});

describe('parsePort', () => {
  it('defaults when unset and parses a valid port', () => {
    expect(parsePort(undefined)).toBe(8787);
    expect(parsePort(undefined, 9000)).toBe(9000);
    expect(parsePort('8080')).toBe(8080);
    expect(parsePort('0')).toBe(0);
  });

  it('rejects non-integer / out-of-range values loudly (no silent random-port bind)', () => {
    expect(() => parsePort('foo')).toThrow(/invalid PORT/);
    expect(() => parsePort('80.5')).toThrow(/invalid PORT/);
    expect(() => parsePort('70000')).toThrow(/invalid PORT/);
    expect(() => parsePort('-1')).toThrow(/invalid PORT/);
  });
});

describe('parsePushEnabled', () => {
  it('defaults to enabled without a server credential or flag', () => {
    expect(parsePushEnabled(undefined)).toBe(true);
    expect(parsePushEnabled('')).toBe(true);
    expect(parsePushEnabled('  ')).toBe(true);
  });

  it.each(['0', 'false', 'off', ' FALSE ', ' Off '])('treats %j as disabled', (value) => {
    expect(parsePushEnabled(value)).toBe(false);
  });

  it.each(['1', 'true', 'on'])('treats %j as enabled', (value) => {
    expect(parsePushEnabled(value)).toBe(true);
  });

  it('rejects unknown values instead of silently enabling push', () => {
    expect(() => parsePushEnabled('of')).toThrow(/VERITY_PUSH_ENABLED/);
  });
});

describe('parseDefaultOnFlag', () => {
  // The shape `parsePushEnabled` was generalised out of, now shared by every
  // default-on kill switch. It names the variable in its own error so a second
  // caller's typo does not report itself as a push misconfiguration.
  it('names the flag it was asked about, not the one it grew out of', () => {
    expect(() => parseDefaultOnFlag('maybe', 'VERITY_RECREATE_ENV_DRIFTED_SANDBOXES')).toThrow(
      /VERITY_RECREATE_ENV_DRIFTED_SANDBOXES/,
    );
  });

  it('leaves an unset flag on', () => {
    expect(parseDefaultOnFlag(undefined, 'VERITY_ANY')).toBe(true);
  });

  // Pinned on the shared function rather than only through the `parsePushEnabled`
  // wrapper: a second caller is a second contract, and "which spellings turn an
  // emergency switch off" is the one thing an operator gets exactly one try at.
  it.each(['1', 'true', 'on', '', '  '])('reads %j as on', (value) => {
    expect(parseDefaultOnFlag(value, 'VERITY_ANY')).toBe(true);
  });

  it.each(['0', 'false', 'off', ' FALSE ', 'Off'])('reads %j as off', (value) => {
    expect(parseDefaultOnFlag(value, 'VERITY_ANY')).toBe(false);
  });
});

describe('candidateRunnerProjectIds', () => {
  // Which runtimes a session's transcripts may sit in, and therefore which ones the
  // delete-time purge has to search. Getting this wrong leaves a conversation on disk
  // after the operator deleted the session — silently, since a purge that finds nothing
  // looks exactly like one with nothing to find.

  it('searches the session’s own project runtime', () => {
    expect(
      candidateRunnerProjectIds({
        projectId: 'proj-1',
        isControlPlaneProject: false,
        controlPlaneRunner: false,
      }),
    ).toEqual(['proj-1']);
  });

  it('searches BOTH runtimes for a control-plane project', () => {
    // Only `claude-acp` turns of such a project run on the shared `verity-control`
    // runtime; a codex turn of the same session stays under its own project id. Both
    // files therefore exist, and searching one runtime would leak the other.
    expect(
      candidateRunnerProjectIds({
        projectId: 'persisted-control',
        isControlPlaneProject: true,
        controlPlaneRunner: true,
      }),
    ).toEqual(['persisted-control', 'verity-control']);
  });

  it('searches only the control-plane runtime for a project-less session', () => {
    expect(
      candidateRunnerProjectIds({
        projectId: null,
        isControlPlaneProject: false,
        controlPlaneRunner: true,
      }),
    ).toEqual(['verity-control']);
  });

  it('finds nothing to search for a project-less session without that runner', () => {
    // Such a session gets the loopback runner, which writes no runner-runtime files at
    // all — so an empty answer here is the correct one, not a missed case.
    expect(
      candidateRunnerProjectIds({
        projectId: null,
        isControlPlaneProject: false,
        controlPlaneRunner: false,
      }),
    ).toEqual([]);
  });

  it('ignores the control-plane runtime for an ordinary project', () => {
    expect(
      candidateRunnerProjectIds({
        projectId: 'proj-1',
        isControlPlaneProject: false,
        controlPlaneRunner: true,
      }),
    ).toEqual(['proj-1']);
  });
});

describe('acpSupervisorWiringRefusal', () => {
  // `opencode-acp` joins the list with ADR 0012 Amendment 4, and with it a new
  // prerequisite: a deployment that enabled OpenCode on the retired HTTP transport
  // needed no runner supervisor at all, and now needs the same complete wiring the
  // other two do. Refusing the turn is the intended answer — the loopback would
  // start an ACP adapter inside the credential-bearing Server.
  it.each(['claude-acp', 'codex-acp', 'opencode-acp'])(
    'fails %s closed without complete wiring',
    (backend) => {
      expect(
        acpSupervisorWiringRefusal({
          runnerSupervisorBackend: backend,
          runnerSupervisor: false,
          dataVolumeRootAvailable: true,
          dockerAvailable: true,
          cloneRootAvailable: true,
        }),
      ).toMatch(/requires complete runner supervisor wiring/);
    },
  );

  it('allows supervised ACP backends', () => {
    const wiring = {
      runnerSupervisor: true,
      dataVolumeRootAvailable: true,
      dockerAvailable: true,
      cloneRootAvailable: true,
    };
    expect(acpSupervisorWiringRefusal({ runnerSupervisorBackend: 'codex-acp', ...wiring })).toBe(
      undefined,
    );
  });
});

describe('sandbox hardening env parsers (C1)', () => {
  it('parseNonNegativeInt: unset → undefined, valid → number, invalid throws', () => {
    expect(parseNonNegativeInt(undefined)).toBeUndefined();
    expect(parseNonNegativeInt('')).toBeUndefined();
    expect(parseNonNegativeInt('512')).toBe(512);
    expect(parseNonNegativeInt('0')).toBe(0);
    expect(() => parseNonNegativeInt('-1')).toThrow(/non-negative integer/);
    expect(() => parseNonNegativeInt('1.5')).toThrow(/non-negative integer/);
  });

  it('parseByteSize: byte count and k/m/g/t suffixes → bytes', () => {
    expect(parseByteSize(undefined)).toBeUndefined();
    expect(parseByteSize('1048576')).toBe(1024 ** 2);
    expect(parseByteSize('512m')).toBe(512 * 1024 ** 2);
    expect(parseByteSize('4g')).toBe(4 * 1024 ** 3);
    expect(parseByteSize('2gb')).toBe(2 * 1024 ** 3);
    expect(() => parseByteSize('lots')).toThrow(/invalid byte size/);
    expect(() => parseByteSize('999999999999999999999t')).toThrow(/supported range/);
    expect(() => parseByteSize('0')).toThrow(/supported range/);
  });

  it('parseSwapSize: 0 means no swap, anything else parses like a memory size', () => {
    expect(parseSwapSize(undefined)).toBeUndefined();
    expect(parseSwapSize('')).toBeUndefined();
    // The Compose default. Routed through parseByteSize this would throw at startup,
    // and every Compose deployment would refuse to boot on the value it ships.
    expect(parseSwapSize('0')).toBe(0);
    expect(parseSwapSize('0g')).toBe(0);
    expect(parseSwapSize(' 0.0 GB ')).toBe(0);
    // Zero takes the same grammar as every other size, not a looser one of its own.
    expect(() => parseSwapSize('0.')).toThrow(/invalid byte size/);
    expect(parseSwapSize('2g')).toBe(2 * 1024 ** 3);
    expect(() => parseSwapSize('-1g')).toThrow(/invalid byte size/);
    expect(() => parseSwapSize('lots')).toThrow(/invalid byte size/);
  });

  it('parseCpuCores: cores → nano-CPUs, invalid throws', () => {
    expect(parseCpuCores(undefined)).toBeUndefined();
    expect(parseCpuCores('1')).toBe(1_000_000_000);
    expect(parseCpuCores('1.5')).toBe(1_500_000_000);
    expect(() => parseCpuCores('0')).toThrow(/positive number of cores/);
    expect(() => parseCpuCores('nope')).toThrow(/positive number of cores/);
  });
});

describe('refreshProjectGitHubToken', () => {
  it('re-mints the project token WITHOUT writing any .gh-token file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-token-refresh-'));
    try {
      const repoDir = join(root, 'Heey-Global-Deep-OCR');
      mkdirSync(repoDir, { recursive: true });
      const project = sampleAppProject();
      const mint = vi.fn(async () => 'fresh-project-token');

      await refreshProjectGitHubToken(project, mint);

      // The mint is exercised (warms the cache / surfaces App-not-configured)...
      expect(mint).toHaveBeenCalledWith(project);
      // ...but nothing is written into the clone dir (the sandbox uses the broker).
      expect(existsSync(join(repoDir, '.gh-token'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('is a no-op on disk even when minting yields no token', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-token-refresh-empty-'));
    try {
      const repoDir = join(root, 'Heey-Global-Deep-OCR');
      mkdirSync(repoDir, { recursive: true });
      const project = sampleAppProject();

      await refreshProjectGitHubToken(project, async () => undefined);
      await refreshProjectGitHubToken(project, async () => '');
      expect(existsSync(join(repoDir, '.gh-token'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('createProjectWorktreeFactory', () => {
  // A writable clone dir (the factory `mkdir`s `<clone>/.verity-sessions`).
  let clone: string;
  beforeEach(() => {
    clone = mkdtempSync(join(tmpdir(), 'verity-project-wt-'));
  });
  afterEach(() => {
    rmSync(clone, { recursive: true, force: true });
  });

  const b64 = (token: string): string =>
    Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');

  it('fetches Forgejo worktrees with rotated connection credentials and scoped CA without minting GitHub tokens', async () => {
    const mint = vi.fn(async () => {
      throw new Error('unexpected GitHub request');
    });
    let revision = 0;
    const connection = vi.fn(async () => ({
      url: 'https://127.0.0.1:3000/owner/repo.git',
      authorization: `Authorization: Basic token-${++revision}`,
      caPath: '/private/connection-ca.pem',
    }));
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push([...args]);
    };
    const factory = createProjectWorktreeFactory(mint, connection);
    const provisioner = factory({ ...sampleAppProject(), kind: 'forgejo' }, clone, {
      refreshBase: true,
      git,
    });
    await provisioner.add('agent/forgejo-one');
    await provisioner.add('agent/forgejo-two');
    const fetches = calls.filter((args) => args.includes('fetch'));
    expect(fetches).toHaveLength(2);
    for (const [index, args] of fetches.entries()) {
      expect(args).toContain('http.followRedirects=false');
      expect(args).toContain(
        'http.https://127.0.0.1:3000/owner/repo.git.sslCAInfo=/private/connection-ca.pem',
      );
      expect(args).toContain(
        `http.https://127.0.0.1:3000/owner/repo.git.extraheader=Authorization: Basic token-${index + 1}`,
      );
    }
    expect(mint).not.toHaveBeenCalled();
  });

  it('fails closed when Forgejo worktree credentials are unavailable', async () => {
    const mint = vi.fn(async () => 'github-token');
    const git: GitRunner = async () => {};
    const factory = createProjectWorktreeFactory(mint);
    const provisioner = factory({ ...sampleAppProject(), kind: 'forgejo' }, clone, {
      refreshBase: true,
      git,
    });
    await expect(provisioner.add('agent/no-forgejo')).rejects.toThrow(
      'Forgejo connection unavailable',
    );
    expect(mint).not.toHaveBeenCalled();
  });

  it('produces a provisioner whose refreshBase fetch carries the minted project token', async () => {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push([...args]);
    };
    const factory = createProjectWorktreeFactory(async () => 'secret-project-token');
    const provisioner = factory(sampleAppProject(), clone, { refreshBase: true, git });

    await provisioner.add('agent/wired');

    const fetch = calls.find((c) => c.includes('fetch'));
    expect(fetch).toBeDefined();
    // The fetch authenticates with the project-scoped token via `-c
    // http.extraheader` (built from `gitAuthHeader`), not the container's narrow
    // global git credential.
    expect(fetch).toEqual([
      '-C',
      clone,
      '-c',
      `http.extraheader=Authorization: Basic ${b64('secret-project-token')}`,
      'fetch',
      'origin',
      'HEAD',
    ]);
    // Worktrees are rooted under the project clone's `.verity-sessions`.
    const add = calls.find((c) => c.includes('worktree') && c.includes('add'));
    expect(add?.[4]).toContain(join(clone, '.verity-sessions'));
  });

  it('mints the token FRESH per add (rotated short-TTL token), scoped to the project', async () => {
    const seen: Array<Pick<ProjectRecord, 'owner' | 'repo'>> = [];
    let n = 0;
    const factory = createProjectWorktreeFactory(async (project) => {
      seen.push({ owner: project.owner, repo: project.repo });
      return `tok-${n++}`;
    });
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push([...args]);
    };
    const provisioner = factory(sampleAppProject(), clone, { refreshBase: true, git });

    await provisioner.add('agent/one');
    await provisioner.add('agent/two');

    expect(seen).toEqual([
      { owner: 'Heey-Global', repo: 'Deep-OCR' },
      { owner: 'Heey-Global', repo: 'Deep-OCR' },
    ]);
    const fetches = calls.filter((c) => c.includes('fetch'));
    expect(fetches[0]?.join(' ')).toContain(
      `http.extraheader=Authorization: Basic ${b64('tok-0')}`,
    );
    expect(fetches[1]?.join(' ')).toContain(
      `http.extraheader=Authorization: Basic ${b64('tok-1')}`,
    );
  });

  it('runs the fetch tokenless when the mint yields no token', async () => {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push([...args]);
    };
    const factory = createProjectWorktreeFactory(async () => undefined);
    const provisioner = factory(sampleAppProject(), clone, { refreshBase: true, git });

    await provisioner.add('agent/notoken');

    const fetch = calls.find((c) => c.includes('fetch'));
    expect(fetch).toEqual(['-C', clone, 'fetch', 'origin', 'HEAD']);
    expect(fetch).not.toContain('-c');
  });

  it('fetches tokenless when minting is unavailable (no .gh-token file fallback)', async () => {
    // A stale clone-dir .gh-token must NOT be read anymore — it would sit in /work.
    writeFileSync(join(clone, '.gh-token'), 'persisted-project-token\n', { mode: 0o600 });
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push([...args]);
    };
    const factory = createProjectWorktreeFactory(async () => undefined);
    const provisioner = factory(sampleAppProject(), clone, { refreshBase: true, git });

    await provisioner.add('agent/filetoken');

    const fetch = calls.find((c) => c.includes('fetch'));
    // No http.extraheader (tokenless) — the persisted file is ignored.
    expect(fetch?.some((a) => a.includes('http.extraheader'))).toBe(false);
    expect(fetch?.some((a) => a.includes('persisted-project-token'))).toBe(false);
  });
});

describe('readBundledDevcontainerFeature (R3.1/#299)', () => {
  const ORIG = process.env.VERITY_FEATURE_DIR;
  afterEach(() => {
    if (ORIG === undefined) delete process.env.VERITY_FEATURE_DIR;
    else process.env.VERITY_FEATURE_DIR = ORIG;
  });

  it('parses the bundled Feature version + returns ref, version, and content identity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-feature-ok-'));
    try {
      writeFileSync(
        join(dir, 'devcontainer-feature.json'),
        JSON.stringify({ id: 'verity-sandbox-toolkit', version: '1.2.3' }),
      );
      process.env.VERITY_FEATURE_DIR = dir;
      expect(readBundledDevcontainerFeature()).toEqual({
        ref: dir,
        version: '1.2.3',
        identity: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('changes the bundled Feature identity when Feature content changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-feature-identity-'));
    try {
      process.env.VERITY_FEATURE_DIR = dir;
      writeFileSync(
        join(dir, 'devcontainer-feature.json'),
        JSON.stringify({ id: 'verity-sandbox-toolkit', version: '1.2.3' }),
      );
      const before = readBundledDevcontainerFeature()?.identity;
      writeFileSync(join(dir, 'install.sh'), '#!/usr/bin/env bash\n');
      const after = readBundledDevcontainerFeature()?.identity;

      expect(before).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(after).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(after).not.toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined (no throw) when the Feature manifest is absent — the dev/test/non-Server case', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-feature-absent-'));
    try {
      // Directory exists but holds no devcontainer-feature.json.
      process.env.VERITY_FEATURE_DIR = dir;
      expect(readBundledDevcontainerFeature()).toBeUndefined();
      // And when the dir itself doesn't exist.
      process.env.VERITY_FEATURE_DIR = join(dir, 'nope');
      expect(readBundledDevcontainerFeature()).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined (no throw) on malformed JSON or a missing version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-feature-bad-'));
    try {
      process.env.VERITY_FEATURE_DIR = dir;
      writeFileSync(join(dir, 'devcontainer-feature.json'), '{ not json');
      expect(readBundledDevcontainerFeature()).toBeUndefined();
      writeFileSync(
        join(dir, 'devcontainer-feature.json'),
        JSON.stringify({ id: 'verity-sandbox-toolkit' }),
      );
      expect(readBundledDevcontainerFeature()).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('publishedDevcontainerFeatureRef (R3.1/#299)', () => {
  const ORIG = process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
  afterEach(() => {
    if (ORIG === undefined) delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    else process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = ORIG;
  });

  it('defaults project devcontainer builds to the published GHCR toolkit Feature (bare semver tag)', () => {
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;

    expect(publishedDevcontainerFeatureRef()).toEqual({
      ref: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
      version: 'published',
      identity: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
    });
  });

  it('strips a leading `v` from the tag — the `v`-prefixed tag is not a resolvable Feature manifest', () => {
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF =
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit:v1.11.6';

    expect(publishedDevcontainerFeatureRef()).toEqual({
      ref: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.11.6',
      version: 'published',
      identity: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.11.6',
    });
  });

  it('uses an explicit Feature ref as the build input and cache identity', () => {
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF =
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123';

    expect(publishedDevcontainerFeatureRef()).toEqual({
      ref: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123',
      version: 'published',
      identity: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123',
    });
  });

  it('rejects :latest toolkit refs because update status needs pinned targets', () => {
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF =
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit:latest';

    expect(() => publishedDevcontainerFeatureRef()).toThrow(
      /VERITY_SANDBOX_TOOLKIT_FEATURE_REF must be pinned/,
    );
  });

  it('can be disabled explicitly for tests or alternate deployments', () => {
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = '   ';

    expect(publishedDevcontainerFeatureRef()).toBeUndefined();
  });
});

describe('normalizeFeatureTag', () => {
  it('strips a leading `v` from a semver tag', () => {
    expect(normalizeFeatureTag('ghcr.io/x/toolkit:v1.14.0')).toBe('ghcr.io/x/toolkit:1.14.0');
  });
  it('leaves a bare semver tag untouched', () => {
    expect(normalizeFeatureTag('ghcr.io/x/toolkit:1.14.0')).toBe('ghcr.io/x/toolkit:1.14.0');
  });
  it('leaves digest pins and tagless refs untouched', () => {
    expect(normalizeFeatureTag('ghcr.io/x/toolkit@sha256:abc')).toBe(
      'ghcr.io/x/toolkit@sha256:abc',
    );
    expect(normalizeFeatureTag('ghcr.io/x/toolkit')).toBe('ghcr.io/x/toolkit');
  });
  it('does not treat a non-version tag beginning with v as a v-prefix', () => {
    expect(normalizeFeatureTag('ghcr.io/x/toolkit:vintage')).toBe('ghcr.io/x/toolkit:vintage');
  });
});

describe('resolveToolkitFeatureRef (devcontainer build key)', () => {
  const ORIG = process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
  const ORIG_FEATURE_DIR = process.env.VERITY_FEATURE_DIR;
  afterEach(() => {
    if (ORIG === undefined) delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    else process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = ORIG;
    if (ORIG_FEATURE_DIR === undefined) delete process.env.VERITY_FEATURE_DIR;
    else process.env.VERITY_FEATURE_DIR = ORIG_FEATURE_DIR;
  });

  it('pins the GHCR Feature to the BAKED bundle version under its bare semver tag (not the local path)', () => {
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.0',
      identity: 'sha256:abc',
    };
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;

    expect(resolveToolkitFeatureRef(bundled)).toEqual({
      ref: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.14.0',
      version: '1.14.0',
      identity: 'sha256:abc',
    });
  });

  it('normalizes a v-prefixed bundle version to the bare tag', () => {
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: 'v1.14.0',
      identity: 'sha256:abc',
    };
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;

    expect(resolveToolkitFeatureRef(bundled)?.ref).toBe(
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.14.0',
    );
  });

  it('keeps the repo from an explicit VERITY_SANDBOX_TOOLKIT_FEATURE_REF override', () => {
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.0',
      identity: 'sha256:abc',
    };
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = 'ghcr.io/acme/toolkit:v1.0.0';

    expect(resolveToolkitFeatureRef(bundled)?.ref).toBe('ghcr.io/acme/toolkit:1.14.0');
  });

  it('keeps the bundle in charge when the digest was resolved by this Server, not configured', () => {
    // The production wiring: no env var, so `main.ts` walked `:latest` back to a
    // digest and handed it over. That digest is NOT an operator pin, and letting
    // it win would inject a toolkit this Server cannot attest against.
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.11',
      identity: 'sha256:bundle',
    };
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    const resolvedDigest = 'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123';

    expect(
      resolveToolkitFeatureRef(bundled, {
        ref: resolvedDigest,
        version: 'published',
        identity: resolvedDigest,
      }),
    ).toEqual({
      ref: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.14.11',
      version: '1.14.11',
      identity: 'sha256:bundle',
    });
  });

  it('honors an explicit digest ref even when a newer bundle is present', () => {
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.11',
      identity: 'sha256:bundle',
    };
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF =
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123';

    expect(resolveToolkitFeatureRef(bundled)).toEqual({
      ref: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123',
      version: 'published',
      identity: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123',
    });
  });

  it('falls back to the published ref when the bundle has the managed source placeholder version', () => {
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '0.0.0-managed',
      identity: 'sha256:bundle',
    };
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;

    expect(resolveToolkitFeatureRef(bundled)).toEqual({
      ref: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
      version: 'published',
      identity: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
    });
  });

  it('falls back to the published ref when no bundle is present (dev/test hosts)', () => {
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    process.env.VERITY_FEATURE_DIR = join(tmpdir(), 'missing-verity-feature-dir');

    expect(resolveToolkitFeatureRef()).toEqual({
      ref: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
      version: 'published',
      identity: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
    });
  });

  it('takes provenance from the caller when one is passed, not from the env', () => {
    // An embedder that configures a digest through `buildEmbeddedServer` and
    // never sets the env var must still outrank the bundle — and one that only
    // hands over a ref it resolved itself must not.
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.11',
      identity: 'sha256:bundle',
    };
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    const digest = 'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:abc123';
    const published = { ref: digest, version: 'published', identity: digest };

    expect(resolveToolkitFeatureRef(bundled, published, true)?.ref).toBe(digest);
    expect(resolveToolkitFeatureRef(bundled, published, false)?.ref).toBe(
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.14.11',
    );
  });

  it('reads operator configuration from the env var alone', () => {
    expect(toolkitFeatureRefIsConfigured(undefined)).toBe(false);
    expect(toolkitFeatureRefIsConfigured('   ')).toBe(false);
    expect(toolkitFeatureRefIsConfigured('ghcr.io/acme/toolkit:1.0.0')).toBe(true);
  });

  it('honors an explicit disable (blank env) even when a bundle is present', () => {
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.0',
      identity: 'sha256:abc',
    };
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = '   ';

    expect(resolveToolkitFeatureRef(bundled)).toBeUndefined();
  });

  it('keeps the Feature on a stock deployment, where the env var is set but blank', () => {
    // `deploy/docker-compose.yml` always exports the variable, empty by default,
    // so blank is what a normal install looks like — not an opt-out. `main.ts`
    // turns that blank into a resolved digest and reports it as UNconfigured;
    // reproduce both halves here, because the disable path above is one trimmed
    // string away and would silently strip the toolkit from every deployment.
    const bundled = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.14.0',
      identity: 'sha256:abc',
    };
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = '';
    const resolved = publishedDevcontainerFeatureRef(
      'ghcr.io/heey-global/verity/verity-sandbox-toolkit@sha256:resolved',
    );

    expect(
      resolveToolkitFeatureRef(
        bundled,
        resolved,
        toolkitFeatureRefIsConfigured(process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF),
      ),
    ).toEqual({
      ref: 'ghcr.io/heey-global/verity/verity-sandbox-toolkit:1.14.0',
      version: '1.14.0',
      identity: 'sha256:abc',
    });
  });
});

it('offers remote control only through the paired TLS ingress', () => {
  const main = readFileSync(new URL('./server-main.ts', import.meta.url), 'utf8');
  expect(main).toMatch(
    /const remoteControlIngress = remoteControlIngressForTls\(\s*backendTls \? 'backend' : 'direct'/u,
  );
  expect(main).toMatch(
    /remoteControlIngress === undefined \? \{\} : \{ remoteControl: remoteControlIngress \}/u,
  );
});

describe('devcontainerBuildOptionsForDockerBaseUrl (R3.1/#299)', () => {
  const ORIG = process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
  afterEach(() => {
    if (ORIG === undefined) delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    else process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = ORIG;
  });

  it('wires the real devcontainer build spawner to the same Docker daemon', () => {
    expect(
      devcontainerBuildOptionsForDockerBaseUrl('unix:///var/run/docker.sock:/v1.41')
        .dockerHostForBuild,
    ).toBe('unix:///var/run/docker.sock');
    expect(
      devcontainerBuildOptionsForDockerBaseUrl('http://docker-socket-proxy:2375/v1.41')
        .dockerHostForBuild,
    ).toBe('tcp://docker-socket-proxy:2375');
    expect(
      typeof devcontainerBuildOptionsForDockerBaseUrl('unix:///var/run/docker.sock')
        .devcontainerBuild,
    ).toBe('function');
  });

  it('passes the published toolkit feature by default and allows explicit opt-out', () => {
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
    expect(devcontainerProvisionerOptionsForDockerBaseUrl('unix:///var/run/docker.sock')).toEqual({
      devcontainerBuild: expect.any(Function),
      dockerHostForBuild: 'unix:///var/run/docker.sock',
      devcontainerFeature: {
        ref: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
        version: 'published',
        identity: DEFAULT_TOOLKIT_FEATURE_FALLBACK,
      },
    });
    process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF = '   ';
    expect(devcontainerProvisionerOptionsForDockerBaseUrl('unix:///var/run/docker.sock')).toEqual({
      devcontainerBuild: expect.any(Function),
      dockerHostForBuild: 'unix:///var/run/docker.sock',
    });
    delete process.env.VERITY_SANDBOX_TOOLKIT_FEATURE_REF;
  });

  it('still accepts an explicit toolkit feature ref for tests and alternate layouts', () => {
    const feature = {
      ref: '/opt/verity-features/verity-sandbox-toolkit',
      version: '1.2.3',
      identity: 'sha256:toolkit-v1',
    };
    expect(
      devcontainerProvisionerOptionsForDockerBaseUrl('unix:///var/run/docker.sock', feature),
    ).toEqual({
      devcontainerBuild: expect.any(Function),
      dockerHostForBuild: 'unix:///var/run/docker.sock',
      devcontainerFeature: feature,
    });
  });
});

describe('control-plane agent credentials', () => {
  it('isolates provider homes and clears legacy credential files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    try {
      mkdirSync(join(root, 'claude'), { recursive: true });
      mkdirSync(join(root, 'codex'), { recursive: true });
      writeFileSync(join(root, 'claude', '.credentials.json'), 'legacy-refresh-secret');
      writeFileSync(join(root, 'codex', 'auth.json'), 'legacy-codex-secret');
      const env = await materializeControlPlaneAgentEnv(root);

      expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, 'claude'));
      expect(readFileSync(join(root, 'claude', '.credentials.json'), 'utf8')).toBe('');
      expect(env.CODEX_HOME).toBe(join(root, 'codex'));
      expect(readFileSync(join(root, 'codex', 'auth.json'), 'utf8')).toBe('');

      await materializeControlPlaneAgentEnv(root);
      expect(readFileSync(join(root, 'claude', '.credentials.json'), 'utf8')).toBe('');
      expect(readFileSync(join(root, 'codex', 'auth.json'), 'utf8')).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses signing with an explanation while real verification still works', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    try {
      const env = await materializeControlPlaneAgentEnv(root, {});
      const signer = env.GIT_CONFIG_VALUE_0;
      expect(env.GIT_CONFIG_COUNT).toBe('1');
      expect(env.GIT_CONFIG_KEY_0).toBe('gpg.ssh.program');
      expect(signer).toBe(join(root, 'git', 'control-plane-git-sign'));

      // Signing is refused, and the message names the actual cause rather than a
      // missing key — that wording is what stops the next session from hunting for
      // another key or committing through the API.
      const refused = spawnSync(signer!, ['-Y', 'sign', '-n', 'git', '-f', 'key.pub', 'payload'], {
        encoding: 'utf8',
      });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('cannot sign commits');
      expect(refused.stderr).toContain('project session');

      // Everything else must reach the real ssh-keygen: git drives signing AND
      // verification through this one program, so refusing wholesale would break
      // reading signed history. Verify a genuine signature THROUGH the wrapper.
      const key = join(root, 'id_ed25519');
      const payload = join(root, 'payload');
      writeFileSync(payload, 'commit buffer\n');
      execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'test', '-f', key]);
      execFileSync('ssh-keygen', ['-Y', 'sign', '-n', 'git', '-f', key, payload]);
      const verified = spawnSync(
        signer!,
        ['-Y', 'check-novalidate', '-n', 'git', '-f', `${key}.pub`, '-s', `${payload}.sig`],
        { encoding: 'utf8', input: readFileSync(payload, 'utf8') },
      );
      expect(verified.status).toBe(0);
      expect(verified.stdout).toContain('Good "git" signature');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the signer executable through concurrent materialization', async () => {
    // Every control-plane session writes this same path. A truncate-then-write
    // would let a session starting mid-write execute an empty script, so the
    // refusal — and verification with it — would fail at random.
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    try {
      const envs = await Promise.all(
        Array.from({ length: 8 }, () => materializeControlPlaneAgentEnv(root, {})),
      );
      const signer = envs[0]?.GIT_CONFIG_VALUE_0 ?? '';
      expect(new Set(envs.map((env) => env.GIT_CONFIG_VALUE_0))).toEqual(new Set([signer]));

      const refused = spawnSync(signer, ['-Y', 'sign', '-n', 'git', '-f', 'k.pub', 'p'], {
        encoding: 'utf8',
      });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('cannot sign commits');
      // No staging file survives to be picked up as a stray executable.
      expect(readdirSync(join(root, 'git'))).toEqual(['control-plane-git-sign']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('appends against the per-call environment, not just the process one', async () => {
    // `withControlPlaneAgentCredentials` layers the caller's `env` between
    // `process.env` and what it loads. Counting only the process env would let a
    // backend-supplied git config list be silently truncated by the count we set.
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    try {
      let seen: NodeJS.ProcessEnv | undefined;
      const inner = {
        run: async (opts: { env?: NodeJS.ProcessEnv }) => {
          seen = opts.env;
          return { sessionId: 's', events: (async function* () {})() };
        },
      };
      const backend = withControlPlaneAgentCredentials(
        inner as unknown as Parameters<typeof withControlPlaneAgentCredentials>[0],
        (inherited) => materializeControlPlaneAgentEnv(root, inherited),
      );

      await backend.run({
        env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.proxy', GIT_CONFIG_VALUE_0: 'p' },
      } as unknown as Parameters<typeof backend.run>[0]);

      expect(seen?.GIT_CONFIG_COUNT).toBe('2');
      expect(seen?.GIT_CONFIG_KEY_1).toBe('gpg.ssh.program');
      // The caller's entry survives at its own index.
      expect(seen?.GIT_CONFIG_KEY_0).toBe('http.proxy');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('appends its git config entry instead of overwriting inherited ones', async () => {
    // `GIT_CONFIG_COUNT` addresses one shared list. Claiming index 0 would drop
    // whatever a deployment already passes in — a credential helper, a proxy —
    // and appending also lets this entry win, since git takes the last one.
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    try {
      const env = await materializeControlPlaneAgentEnv(root, {
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'credential.helper',
        GIT_CONFIG_VALUE_0: 'store',
        GIT_CONFIG_KEY_1: 'http.proxy',
        GIT_CONFIG_VALUE_1: 'http://proxy:3128',
      });

      expect(env.GIT_CONFIG_COUNT).toBe('3');
      expect(env.GIT_CONFIG_KEY_2).toBe('gpg.ssh.program');
      expect(env.GIT_CONFIG_VALUE_2).toBe(join(root, 'git', 'control-plane-git-sign'));
      // The inherited pair is untouched — it is not this function's to restate.
      expect(env.GIT_CONFIG_KEY_0).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('serves the centrally stored Claude access token to agent processes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    const stored = JSON.stringify({
      claudeAiOauth: {
        accessToken: 'central-access-token',
        refreshToken: 'central-refresh-token',
        expiresAt: 4_102_444_800_000,
      },
    });
    const sync = startClaudeCredentialSync(
      {
        getVeritySettings: vi.fn(async () => ({ claudeCodeOauthCredentialsJson: stored })),
        updateVeritySettings: vi.fn(async () => undefined),
      },
      root,
    );
    try {
      await expect(sync.getAccessToken()).resolves.toBe('central-access-token');
    } finally {
      await sync.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('serializes DB refreshes without projecting refresh credentials to runtimes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-control-plane-agent-env-'));
    mkdirSync(join(root, 'claude'), { recursive: true });
    writeFileSync(join(root, 'claude', '.credentials.json'), 'legacy-refresh-secret');
    let stored = JSON.stringify({
      claudeAiOauth: { accessToken: 'db-old', refreshToken: 'consumed', expiresAt: 200 },
    });
    const refreshed = JSON.stringify({
      claudeAiOauth: { accessToken: 'db-new', refreshToken: 'db-rotated', expiresAt: 200 },
    });
    const sync = startClaudeCredentialSync(
      {
        getVeritySettings: vi.fn(async () => ({ claudeCodeOauthCredentialsJson: stored })),
        updateVeritySettings: vi.fn(async (patch) => {
          stored = patch.claudeCodeOauthCredentialsJson ?? stored;
          return undefined;
        }),
      },
      root,
    );
    try {
      const changed = vi.fn();
      sync.onCredentialsChanged(changed);
      await sync.persistCredentials({ claudeCodeOauthCredentialsJson: refreshed }, async () => {
        stored = refreshed;
      });
      await new Promise<void>((resolve) => queueMicrotask(resolve));

      expect(stored).toBe(refreshed);
      expect(changed).toHaveBeenCalledOnce();
      expect(readFileSync(join(root, 'claude', '.credentials.json'), 'utf8')).toBe('');
    } finally {
      await sync.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('injects materialized agent env into control-plane backend runs', async () => {
    let seen: NodeJS.ProcessEnv | undefined;
    const backend = withControlPlaneAgentCredentials(
      {
        run: async (opts) => {
          seen = opts.env;
          return { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
        },
      },
      async () => ({ CLAUDE_CONFIG_DIR: '/db/claude', CODEX_HOME: '/db/codex' }),
    );

    await backend.run({
      store: {} as never,
      worktree: '/wt',
      cwd: '/wt',
      env: {
        CLAUDE_TEST_LEAK: 'server-env',
        DATABASE_URL: 'postgres://server-secret',
        PATH: '/safe/bin',
      },
    });

    expect(seen?.CLAUDE_TEST_LEAK).toBeUndefined();
    expect(seen?.DATABASE_URL).toBeUndefined();
    expect(seen?.PATH).toBe('/safe/bin');
    expect(seen?.CLAUDE_CONFIG_DIR).toBe('/db/claude');
    expect(seen?.CODEX_HOME).toBe('/db/codex');
  });

  it('preserves runner supervisor backend capability through credential wrapping', () => {
    const backend = withControlPlaneAgentCredentials(
      {
        runnerSupervisorBackend: 'claude-acp',
        run: async () => ({ sessionId: 's1', exitCode: 0, stderr: '', aborted: false }),
      },
      async () => ({ CLAUDE_CONFIG_DIR: '/db/claude' }),
    );

    expect(backend.runnerSupervisorBackend).toBe('claude-acp');
  });
});
