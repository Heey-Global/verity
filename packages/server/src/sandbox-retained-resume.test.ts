import { describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from '@verity/store';
import { DockerError, type ContainerInspect, type DockerClient } from './docker.js';
import { ProjectEgressHealthError } from './project-egress-health.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { projectRelayContainerName } from './project-relay-identity.js';
import { defaultProjectRelay } from './provisioner.test-helper.js';
import {
  RetainedResumeError,
  resumeRetainedSandbox,
  type RetainedResumeHost,
} from './sandbox-retained-resume.js';

const project = { id: 'p', containerName: 'dev-p' } as ProjectRecord;
const inspect: ContainerInspect = { id: 'cid', running: false };

function host(reactivate: NonNullable<RetainedResumeHost['opts']['projectRelay']['reactivate']>) {
  const startContainer = vi.fn(async () => undefined);
  const stopContainer = vi.fn(async () => undefined);
  const docker = {
    startContainer,
    stopContainer,
    inspectContainer: vi.fn(async () => ({ id: 'cid', running: true })),
  } as unknown as DockerClient;
  const reactivateSpy = vi.fn(reactivate);
  const sleep = vi.fn(async () => undefined);
  const sandboxStarted = vi.fn();
  const relay = { ...defaultProjectRelay(), reactivate: reactivateSpy, sleep };
  const value: RetainedResumeHost = {
    opts: { docker, projectRelay: relay } as unknown as RetainedResumeHost['opts'],
    containerCommand: vi.fn(),
    relayBinding: async () => ({}) as never,
    rewriteMountedSecretFile: vi.fn(),
    chownRunnerFile: vi.fn(),
    supervisorReachable: vi.fn(async () => undefined),
    sandboxStarted,
    notifyRunnerReady: vi.fn(),
  };
  return { value, startContainer, stopContainer, reactivate: reactivateSpy, sleep, sandboxStarted };
}

describe('resumeRetainedSandbox', () => {
  it('starts the retained container after its relay generation is awake', async () => {
    const h = host(async () => ({
      identity: { projectId: 'p', userId: 'u', projectDefault: true, containerGeneration: 'g1' },
      signingCapability: 's',
      githubCapability: 'g',
    }));
    await resumeRetainedSandbox(h.value, {
      project,
      inspect,
      generation: 'g1',
      egress: undefined,
      commit: async () => undefined,
    });
    expect(h.reactivate).toHaveBeenCalledOnce();
    expect(h.startContainer).toHaveBeenCalledWith('cid');
    expect(h.sandboxStarted).toHaveBeenCalledWith(project);
  });

  it('blocks an unverified wake but rolls back to the exact parked container', async () => {
    const h = host(async () => ({
      identity: { projectId: 'p', userId: 'u', projectDefault: true, containerGeneration: 'g1' },
      signingCapability: 's',
      githubCapability: 'g',
    }));
    h.value.opts.admitImageOverride = vi.fn().mockRejectedValue(new Error('signature failed'));
    const target = {
      project,
      inspect: { ...inspect, image: 'ghcr.io/heey-global/verity/verity-sandbox:v1.2.3' },
      generation: 'g1',
      egress: undefined,
      commit: async () => undefined,
    };
    await expect(resumeRetainedSandbox(h.value, target)).rejects.toThrow('signature failed');
    expect(h.startContainer).not.toHaveBeenCalled();
    await resumeRetainedSandbox(h.value, { ...target, reason: 'replacement-rollback' });
    expect(h.startContainer).toHaveBeenCalledWith('cid');
    expect(h.value.opts.admitImageOverride).toHaveBeenCalledOnce();
  });

  it('rewrites the shared DNS projection for the retained relay before starting', async () => {
    const h = host(async () => ({
      identity: { projectId: 'p', userId: 'u', projectDefault: true, containerGeneration: 'g1' },
      signingCapability: 's',
      githubCapability: 'g',
    }));
    h.value.opts.gitSecretRoot = '/secrets';
    h.value.opts.projectRelay.claudeGatewayUrl = () => 'https://old-relay:8443';
    let contents = 'nameserver 10.0.0.99\n';
    h.value.rewriteMountedSecretFile = (path, value) => {
      if (path === '/secrets/dns/resolv.p.conf') contents = value;
    };
    h.startContainer.mockImplementation(async () => {
      expect(contents).toContain('nameserver 10.0.0.7');
      expect(contents).not.toContain('10.0.0.99');
    });
    await resumeRetainedSandbox(h.value, {
      project,
      inspect: {
        ...inspect,
        mounts: [{ destination: '/etc/resolv.conf', source: '/secrets/dns/resolv.p.conf' }],
        extraHosts: ['old-relay:10.0.0.7'],
      },
      generation: 'g1',
      egress: undefined,
      commit: async () => undefined,
    });
    expect(h.startContainer).toHaveBeenCalledOnce();
  });

  // A relay removed while its generation slept can never be reactivated; the caller
  // must learn that, not just "failed", to replace the Sandbox instead of retrying.
  it('reports a missing relay generation and stops the container again', async () => {
    const h = host(async () => {
      throw new DockerError({
        kind: 'container_not_found',
        id: projectRelayContainerName({ projectId: 'p', containerGeneration: 'g1' }),
      });
    });
    const error = await resumeRetainedSandbox(h.value, {
      project,
      inspect,
      generation: 'g1',
      egress: undefined,
      commit: async () => undefined,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RetainedResumeError);
    expect((error as RetainedResumeError).relayMissing).toBe(true);
    expect((error as RetainedResumeError).cleanupFailures).toEqual([]);
    expect(h.startContainer).not.toHaveBeenCalled();
    expect(h.stopContainer).toHaveBeenCalledWith('cid');
    // Never awake, so there is nothing to put back to sleep.
    expect(h.sleep).not.toHaveBeenCalled();
  });

  // Recording the Sandbox as running is part of the resume: if that write fails,
  // a started container with an awake relay must not outlive a store that still
  // says it sleeps.
  it('rolls the start back when recording it fails', async () => {
    const h = host(async () => ({
      identity: { projectId: 'p', userId: 'u', projectDefault: true, containerGeneration: 'g1' },
      signingCapability: 's',
      githubCapability: 'g',
    }));
    const error = await resumeRetainedSandbox(h.value, {
      project,
      inspect,
      generation: 'g1',
      egress: undefined,
      commit: async () => {
        throw new Error('store unavailable');
      },
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RetainedResumeError);
    expect(h.startContainer).toHaveBeenCalledWith('cid');
    expect(h.stopContainer).toHaveBeenCalledWith('cid');
    expect(h.sleep).toHaveBeenCalledOnce();
  });
});

it.each(['acknowledged', 'lost', 'relay start'] as const)(
  'tears down the retired relay when the retirement reply is %s',
  async (reply) => {
    const identity = { projectId: 'p', containerGeneration: 'g1' };
    const cause = new ProjectEgressHealthError('timeout', { operation: 'start' });
    const failure =
      reply === 'relay start'
        ? new AggregateError([cause], 'Relay activation and rollback failed', { cause })
        : cause;
    const h = host(async () => {
      if (reply === 'relay start') throw failure;
      return {
        identity: { ...identity, userId: 'u', projectDefault: true },
        signingCapability: 's',
        githubCapability: 'g',
      };
    });
    const commands: string[] = [];
    const lost = new ProjectEgressHealthError('timeout', { operation: 'retire' });
    const egress = new ProjectEgressLifecycle(async (command) => {
      const { operation } = command;
      commands.push(operation);
      if (operation === 'start') throw cause;
      if (operation === 'inspect-start') return { state: 'denied', generation: 'g1' };
      if (operation === 'retire') {
        expect(command.preserveSandbox).toBe(true);
        if (reply === 'lost') throw lost;
        return { state: 'retired', generation: 'g1' };
      }
      if (operation === 'current') return { state: 'current', projectId: 'p', binding: null };
      throw new Error('Unexpected host operation');
    }, {});
    const stop = vi.spyOn(h.value.opts.projectRelay, 'stop').mockImplementation(async () => {
      expect(commands.at(-1)).toBe(reply === 'lost' ? 'current' : 'retire');
    });
    const commit = vi.fn();
    await expect(
      resumeRetainedSandbox(h.value, { project, inspect, generation: 'g1', egress, commit }),
    ).rejects.toMatchObject({
      cause: failure,
      cleanupFailures: reply === 'lost' ? [lost] : [],
      generationRetired: true,
    });
    expect(stop).toHaveBeenCalledWith({ projectId: 'p', projectDefault: true });
    expect(h.sleep).not.toHaveBeenCalled();
    expect(h.stopContainer).toHaveBeenCalledExactlyOnceWith('cid');
    expect(commit).not.toHaveBeenCalled();
  },
);

it.each(['timeout', 'authentication_failed', 'host_not_ready'] as const)(
  'keeps the generation retryable when start was not accepted (%s)',
  async (reason) => {
    const cause = new ProjectEgressHealthError(reason, {
      operation: reason === 'timeout' ? 'prepare' : 'start',
      rejectedBeforeDispatch: reason === 'host_not_ready',
    });
    const h = host(async () => {
      if (reason === 'timeout') throw cause;
      return {
        identity: { projectId: 'p', containerGeneration: 'g1', userId: 'u', projectDefault: true },
        signingCapability: 's',
        githubCapability: 'g',
      };
    });
    const egress = new ProjectEgressLifecycle(async (command) => {
      if (command.operation === 'start') throw cause;
      throw new Error('Unexpected host operation');
    }, {});
    const prepare = vi.spyOn(egress, 'prepare').mockResolvedValue({
      projectId: 'p',
      generation: 'g1',
      networkId: 'a'.repeat(64),
      networkName: 'test-egress',
      bridge: 'vep0123456789ab',
    });
    const retire = vi.spyOn(egress, 'retire');
    await expect(
      resumeRetainedSandbox(h.value, {
        project,
        inspect,
        generation: 'g1',
        egress,
        commit: vi.fn(),
      }),
    ).rejects.toMatchObject({ cause, cleanupFailures: [], generationRetired: false });
    expect(prepare).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  },
);
