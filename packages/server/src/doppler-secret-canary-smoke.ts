import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runAgentSpawnBroker } from '../../../features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs';
import { runTrustedCliViaBroker } from '../../../features/verity-sandbox-toolkit/bin/verity-runner-supervisor.mjs';
import { verifySecretCanary } from './secret-canary.js';

const runtimeDir = await mkdtemp(join(tmpdir(), 'verity-secret-canary-'));
const secretDir = join(runtimeDir, 'trusted-cli-secrets');
let broker: Awaited<ReturnType<typeof runAgentSpawnBroker>> | undefined;
try {
  const turnDir = join(runtimeDir, 'turns', 'canary-turn');
  await mkdir(turnDir, { recursive: true });
  await writeFile(
    join(turnDir, 'request.json'),
    `${JSON.stringify({
      turnId: 'canary-turn',
      cwd: process.cwd(),
      backend: 'codex-acp',
      trustedCliExecution: true,
    })}\n`,
  );
  // The unprivileged CLI must be able to traverse the parent of its per-call secret directory.
  await chmod(runtimeDir, 0o711);
  const activeBroker = await runAgentSpawnBroker({
    controlDir: runtimeDir,
    runtimeDir,
    enforceRoot: true,
    // Hosted runners can grant their login user write access to /usr/local/bin.
    env: { PATH: '/usr/lib/verity-canary:/usr/bin:/bin' },
    scriptSandboxPath: '/usr/lib/verity-canary/verity-script-sandbox',
    agentUid: Number(process.env.SUDO_UID ?? 1000),
    agentGid: Number(process.env.SUDO_GID ?? 1000),
    worktreeRoot: process.cwd(),
    secretDir,
  });
  broker = activeBroker;
  await verifySecretCanary(
    process.argv.includes('--builtin'),
    secretDir,
    'packages/server/dist/doppler-secret-canary-env-hash.js',
    async (input) => {
      const result = await runTrustedCliViaBroker(
        { ...input, secrets: [...input.secrets], command: [...input.command] },
        { runtimeDir, brokerSocket: activeBroker.socketPath },
      );
      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        ...(result.timedOut === true ? { timedOut: true as const } : {}),
        ...(result.truncated === true ? { truncated: true as const } : {}),
      };
    },
  );
  process.stdout.write('brokered secret canary passed (hash verified)\n');
} finally {
  await broker?.close();
  await rm(runtimeDir, { recursive: true, force: true });
}
