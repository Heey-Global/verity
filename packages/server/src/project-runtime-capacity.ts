import type { ProjectRecord } from '@verity/store';
import type { RuntimeRunner } from './project-runtime.js';

export interface CapacityLeaseInput {
  userId: string;
  generation: string;
  action: 'create' | 'status' | 'retire';
  operationId: string;
}
export interface CapacityLeaseReply {
  ok: true;
  capacityLeaseVersion: 1;
  operationId: string;
  generation: string;
  state: 'held' | 'idle' | 'retired' | 'unknown';
  path: string;
  identity?: { device: string; inode: string };
}

const ROOT = '/run/verity-capacity-leases';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
// The bridge is constant; only the validated protocol frame travels on stdin.
const BRIDGE = `const net=require('node:net');let input='',output='';
process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{input+=chunk;if(input.length>2048)process.exit(1)});
process.stdin.on('end',()=>{const socket=net.createConnection('/run/verity-runner-broker/agent-spawn-broker.sock');
socket.setTimeout(10000,()=>{socket.destroy();process.exit(1)});socket.on('error',()=>process.exit(1));
socket.on('connect',()=>socket.write(input));socket.on('data',chunk=>{output+=chunk;if(output.length>4096)process.exit(1)});
socket.on('end',()=>{try{const value=JSON.parse(output);if(value.ok!==true)process.exit(1);process.stdout.write(JSON.stringify(value))}catch{process.exit(1)}});});`;
// The lease bridge and the generation evidence read the same labels: a lease can
// only start after the bridge matched them on this daemon, so an empty label
// query for that generation cannot stem from differently labelled containers.
const PROJECT_LABEL = 'verity.project-id';
const GENERATION_LABEL = 'verity.container-generation';
const LABELS = `{{json (index .Config.Labels "${PROJECT_LABEL}")}}\n{{json (index .Config.Labels "${GENERATION_LABEL}")}}`;
const INSPECT = `{{json .Id}}\n{{json .State.Running}}\n${LABELS}`;

/** The caller resolves the user's sandbox from the store, never from request input. */
export async function requestProjectCapacityLease(
  project: ProjectRecord,
  input: CapacityLeaseInput,
  options: { runner: RuntimeRunner; dockerCommand: string; env: NodeJS.ProcessEnv },
): Promise<CapacityLeaseReply> {
  if (
    typeof input.operationId !== 'string' ||
    !UUID.test(input.operationId) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(input.generation) ||
    !['create', 'status', 'retire'].includes(input.action) ||
    typeof input.userId !== 'string' ||
    !input.userId
  ) {
    throw new Error('Invalid capacity lease request.');
  }
  const path = `${ROOT}/${input.operationId}.lock`;
  const unknown: CapacityLeaseReply = {
    ok: true,
    capacityLeaseVersion: 1,
    operationId: input.operationId,
    generation: input.generation,
    state: 'unknown',
    path,
  };
  try {
    const inspect = await options.runner(
      options.dockerCommand,
      ['inspect', '--format', INSPECT, project.containerName],
      { env: options.env, timeoutMs: 10_000, maxBuffer: 4096 },
    );
    const lines = (inspect?.stdout ?? '')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    if (
      lines.length !== 4 ||
      typeof lines[0] !== 'string' ||
      !/^[a-f0-9]{64}$/.test(lines[0]) ||
      lines[1] !== true ||
      lines[2] !== project.id ||
      lines[3] !== input.generation
    )
      return unknown;
    const result = await options.runner(
      options.dockerCommand,
      ['exec', '-i', '--user', '0', lines[0], 'node', '-e', BRIDGE],
      {
        env: options.env,
        timeoutMs: 15_000,
        maxBuffer: 4096,
        stdin:
          JSON.stringify({
            protocolVersion: 1,
            kind: 'capacity-lease',
            action: input.action,
            generation: input.generation,
            operationId: input.operationId,
          }) + '\n',
      },
    );
    const response = JSON.parse(result?.stdout ?? '') as CapacityLeaseReply;
    if (
      response.ok !== true ||
      response.capacityLeaseVersion !== 1 ||
      response.operationId !== input.operationId ||
      response.generation !== input.generation ||
      response.path !== path ||
      !['held', 'idle', 'retired', 'unknown'].includes(response.state) ||
      (response.state !== 'unknown' &&
        (!response.identity ||
          typeof response.identity.device !== 'string' ||
          typeof response.identity.inode !== 'string' ||
          !/^[0-9]+$/.test(response.identity.device) ||
          !/^[0-9]+$/.test(response.identity.inode)))
    )
      return unknown;
    return response;
  } catch {
    return unknown;
  }
}

const OWNER_INSPECT = `{{json .State.Running}}\n{{json .State.StartedAt}}\n${LABELS}`;
/** Required distance between the lease and a later container start, after the
 * daemon's measured clock offset and the measurement's own uncertainty. */
const RESTART_MARGIN_MS = 60_000;
const EVIDENCE_TIMEOUT_MS = 5_000;
// A generation normally has one container, briefly a parked copy as well; a larger
// inventory is unexpected and stays reserved.
const MAX_OWNER_CONTAINERS = 4;

/**
 * Host evidence that every process of a capacity lease's container generation has
 * ended: Docker lists no container of that generation, or each listed one is
 * stopped or was started again after the lease was created. A restart or stop
 * kills the whole process tree, including the writer that held the lease, and
 * it also clears the in-container broker record under /run, so the broker alone
 * can never prove retirement afterwards. A `reserved` lease cannot start without
 * the bridge's label match, and a started one already passed it on this daemon.
 * Any failure or ambiguity is `false`.
 */
export async function projectCapacityOwnerEnded(
  owner: { projectId: string; generation: string; leaseCreatedAt: Date },
  options: { runner: RuntimeRunner; dockerCommand: string; env: NodeJS.ProcessEnv },
): Promise<boolean> {
  const createdAt = owner.leaseCreatedAt instanceof Date ? owner.leaseCreatedAt.getTime() : NaN;
  if (
    typeof owner.projectId !== 'string' ||
    !owner.projectId ||
    /[\s=]/.test(owner.projectId) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(owner.generation) ||
    !Number.isFinite(createdAt)
  )
    return false;
  try {
    const listed = await options.runner(
      options.dockerCommand,
      [
        'ps',
        '--all',
        '--no-trunc',
        '--filter',
        `label=${PROJECT_LABEL}=${owner.projectId}`,
        '--filter',
        `label=${GENERATION_LABEL}=${owner.generation}`,
        '--format',
        '{{.ID}}',
      ],
      { env: options.env, timeoutMs: EVIDENCE_TIMEOUT_MS, maxBuffer: 4096 },
    );
    if (!listed || typeof listed.stdout !== 'string') return false;
    const ids = listed.stdout.split('\n').filter((line) => line.trim() !== '');
    if (ids.length > MAX_OWNER_CONTAINERS || ids.some((id) => !/^[a-f0-9]{64}$/.test(id)))
      return false;
    let clock: { offsetMs: number; uncertaintyMs: number } | undefined;
    for (const id of ids) {
      const inspect = await options.runner(
        options.dockerCommand,
        ['inspect', '--format', OWNER_INSPECT, id],
        { env: options.env, timeoutMs: EVIDENCE_TIMEOUT_MS, maxBuffer: 4096 },
      );
      const lines = (inspect?.stdout ?? '')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown);
      if (
        lines.length !== 4 ||
        typeof lines[0] !== 'boolean' ||
        typeof lines[1] !== 'string' ||
        lines[2] !== owner.projectId ||
        lines[3] !== owner.generation
      )
        return false;
      if (lines[0] === false) continue;
      // StartedAt is the daemon's clock and createdAt the Server's; a remote daemon
      // running ahead would otherwise make a live writer's container look restarted.
      clock ??= await daemonClockOffset(options);
      const startedAt = Date.parse(lines[1]) - clock.offsetMs;
      if (
        !Number.isFinite(startedAt) ||
        startedAt - createdAt <= RESTART_MARGIN_MS + clock.uncertaintyMs
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The daemon clock minus the Server clock, bounded by the round trip. Throws when unknown. */
async function daemonClockOffset(options: {
  runner: RuntimeRunner;
  dockerCommand: string;
  env: NodeJS.ProcessEnv;
}): Promise<{ offsetMs: number; uncertaintyMs: number }> {
  const before = Date.now();
  const info = await options.runner(
    options.dockerCommand,
    ['info', '--format', '{{json .SystemTime}}'],
    { env: options.env, timeoutMs: EVIDENCE_TIMEOUT_MS, maxBuffer: 4096 },
  );
  const after = Date.now();
  const value = JSON.parse(info?.stdout ?? '') as unknown;
  const daemon = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(daemon) || after < before) throw new Error('Daemon clock unavailable.');
  return { offsetMs: daemon - (before + after) / 2, uncertaintyMs: after - before };
}
