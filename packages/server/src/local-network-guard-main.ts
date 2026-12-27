/**
 * The guard container's process. It runs in the host's network namespace with NET_ADMIN and
 * nothing else, and answers only on a Unix socket in a directory shared with the Server.
 *
 * It uses Node's own modules only, so it starts in the time a Docker restart leaves it.
 */
import { spawn } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  LOCAL_NETWORK_TABLE,
  daemonNameServers,
  localNetworkRules,
  nameServers,
  parseLocalNetworkState,
  parseRefusedAttempts,
  type LocalNetworkAttempt,
  type LocalNetworkState,
} from './local-network-rules.js';

const directory = process.env.VERITY_LOCAL_NETWORK_DIR ?? '/run/verity-local-network';
const socketPath = join(directory, 'control.sock');
const statePath = join(directory, 'state.json');
const MAX_BODY = 8 * 1024 * 1024;

/** Tells the Server that the host's firewall refused, not this process. */
class FirewallError extends Error {}

function nft(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('nft', args, { timeout: 10_000, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let problem = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (problem += chunk));
    child.on('error', reject);
    child.stdin.on('error', () => undefined);
    // A crash prints nothing, so the signal is the only trace of it.
    child.on('close', (code, signal) =>
      code === 0
        ? resolve(output)
        : reject(
            new FirewallError(
              problem.slice(0, 500) || `nft ended with ${signal ?? `code ${String(code)}`}`,
            ),
          ),
    );
    child.stdin.end(input);
  });
}

/** Rename, so neither a boot nor a restart ever reads half a file. */
async function replaceFile(path: string, contents: string, mode: number): Promise<void> {
  const temporary = `${path}.next`;
  await writeFile(temporary, contents, { mode });
  await rename(temporary, path);
}

/**
 * Docker restarts sandboxes on its own when the host boots, before this process or the Server
 * can act. A oneshot unit loads the same rules before Docker starts. One-time allowances are
 * left out: their remaining time means nothing after a reboot.
 */
const BOOT_RULES = '/etc/verity-local-network/boot.nft';
const BOOT_UNIT = `# Written by the Verity Server. Loads the rules that keep project sandboxes out of the
# local network before Docker restarts them.
[Unit]
Description=Verity local network rules for project sandboxes
After=local-fs.target nftables.service
Before=docker.service
ConditionPathExists=${BOOT_RULES}

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f ${BOOT_RULES}

[Install]
WantedBy=multi-user.target
`;
let bootRules: string | undefined;
async function writeBootRules(state: LocalNetworkState): Promise<boolean> {
  const host = process.env.VERITY_LOCAL_NETWORK_HOST_ROOT;
  if (host === undefined) return false;
  if (!(await stat(join(host, 'run/systemd/system')).catch(() => undefined))?.isDirectory())
    return false;
  // The unit runs the host's own nft; without it, it would fail unnoticed on every boot.
  if ((await lstat(join(host, 'usr/sbin/nft')).catch(() => undefined)) === undefined) return false;
  const rules = localNetworkRules(
    { ...state, allowed: state.allowed.filter((entry) => entry.expiresAt === null) },
    Date.now(),
  );
  if (rules === bootRules) return true;
  await replaceFile(join(host, BOOT_RULES), rules, 0o600);
  const units = join(host, 'etc/systemd/system');
  await replaceFile(join(units, 'verity-local-network.service'), BOOT_UNIT, 0o644);
  // What `systemctl enable` does; systemd reads it on the next boot, so nothing is reloaded now.
  const wants = join(units, 'multi-user.target.wants');
  await mkdir(wants, { recursive: true });
  await symlink(
    '../verity-local-network.service',
    join(wants, 'verity-local-network.service'),
  ).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  bootRules = rules;
  return true;
}

/**
 * The name servers a build step uses. BuildKit takes the host's resolver file, or systemd's
 * own list when that file only names the local stub, and hands it to the step unchanged.
 */
async function hostResolvers(): Promise<string[]> {
  const host = process.env.VERITY_LOCAL_NETWORK_HOST_ROOT;
  if (host === undefined) return [];
  for (const path of ['etc/resolv.conf', 'run/systemd/resolve/resolv.conf']) {
    const servers = nameServers(await readFile(join(host, path), 'utf8').catch(() => ''));
    if (servers.length > 0) return servers;
  }
  return [];
}

async function daemonResolvers(): Promise<string[]> {
  const host = process.env.VERITY_LOCAL_NETWORK_HOST_ROOT;
  if (host === undefined) return [];
  return readFile(join(host, 'etc/docker/daemon.json'), 'utf8')
    .then(daemonNameServers)
    .catch(() => []);
}

let applied: string | undefined;

/** Returns the attempts refused so far: replacing the table would otherwise forget them. */
async function apply(state: LocalNetworkState): Promise<LocalNetworkAttempt[]> {
  const digest = JSON.stringify(state);
  // The table is gone when someone flushed the ruleset, so what was applied is not proof.
  const present = await nft(['list', 'chain', 'inet', LOCAL_NETWORK_TABLE, 'forward']).then(
    () => true,
    () => false,
  );
  const attempts = present ? await refused() : [];
  if (present && applied === digest) return attempts;
  await nft(['-f', '-'], localNetworkRules(state, Date.now()));
  applied = digest;
  await replaceFile(statePath, digest, 0o600);
  return attempts;
}

async function refused() {
  const lists = await Promise.all(
    ['refused4', 'refused6'].map((set) =>
      nft(['-j', 'list', 'set', 'inet', LOCAL_NETWORK_TABLE, set]),
    ),
  );
  return lists.flatMap((list) => parseRefusedAttempts(JSON.parse(list)));
}

// Restore the last rules before the Server asks: after a restart it may take longer to start.
await readFile(statePath, 'utf8')
  .then((text) => apply(parseLocalNetworkState(JSON.parse(text))))
  .catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('verity: could not restore the local network rules', error);
  });

let queue: Promise<unknown> = Promise.resolve();
const server = createServer((request, response) => {
  const answer = (status: number, body: object) =>
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (request.method !== 'POST' || request.url !== '/v1/sync') {
    request.resume();
    answer(404, { error: 'not found' });
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  request.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY) request.destroy();
    else chunks.push(chunk);
  });
  request.on('end', () => {
    const run = queue.then(async () => {
      const sent = parseLocalNetworkState(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const hostServers = await hostResolvers();
      const state = {
        ...sent,
        buildResolvers: hostServers,
        // Docker before 26 sends a container's queries to the host's servers from the
        // container's own network, so sandboxes need them as well.
        sandboxResolvers: [...sent.sandboxResolvers, ...(await daemonResolvers()), ...hostServers],
      };
      const attempts = await apply(state);
      // A host that cannot take the boot unit is still guarded now; the Server reports the gap.
      const boot = await writeBootRules(state).catch((error: unknown) => {
        console.warn('verity: could not store the local network rules for the next boot', error);
        return false;
      });
      return { refused: attempts, boot };
    });
    queue = run.catch(() => undefined);
    run.then(
      (result) => answer(200, result),
      (error: unknown) =>
        answer(500, {
          error: error instanceof Error ? error.message : 'failed',
          firewall: error instanceof FirewallError,
        }),
    );
  });
});
await rm(socketPath, { force: true });
server.listen(socketPath, () => {
  void chmod(socketPath, 0o660);
});
// The rules stay in place when this process ends; only a new state changes them.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0));
