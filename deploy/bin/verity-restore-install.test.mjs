import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';

test('restore shell sends credentials only over stdin, uses explicit selection and keeps the trial off canonical volumes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'restore-shell-'));
  const state = join(root, 'state');
  const source = join(root, "copied backup'$(false)");
  const bin = join(root, 'bin');
  const log = join(root, 'docker.log');
  await Promise.all([mkdir(state, { mode: 0o700 }), mkdir(source), mkdir(bin)]);
  await mkdir(join(state, 'restore'), { mode: 0o700 });
  const id = '11111111-1111-4111-8111-111111111111';
  const repository = '22222222-2222-4222-8222-222222222222-r1';
  const docker = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args)+'\\n');
if(args[0] === 'volume') process.exit(1);
if(args[0] !== 'run') process.exit(2);
let bytes = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => bytes += chunk);
process.stdin.on('end', () => {
 const input = JSON.parse(bytes); const c = input.configuration;
 if(input.recoveryKey !== 'private-recovery' || input.masterPassword !== 'private-master') process.exit(3);
 let job;
 if(c.action === 'begin') job = { id: '${id}', selection: c.selection, phase: 'verifying' };
 else { job = JSON.parse(fs.readFileSync(${JSON.stringify(join(state, 'restore/job'))})); const phases = ['verifying','verified','staged','trial']; job.phase = phases[phases.indexOf(job.phase)+1]; }
 fs.writeFileSync(${JSON.stringify(join(state, 'restore/job'))}, JSON.stringify(job), {mode:0o600});
 if(job.phase === 'trial') { fs.mkdirSync(${JSON.stringify(join(state, 'restore', id))}, {recursive:true}); fs.writeFileSync(${JSON.stringify(join(state, 'restore', id, 'safe-key'))}, JSON.stringify({status:'missing',secrets:2})); }
 console.log(JSON.stringify(job));
});
`;
  await writeFile(join(bin, 'docker'), docker, { mode: 0o755 });
  const script = `set -euo pipefail
die() { printf '%s\\n' "$*" >&2; exit 1; }
read_state() { if [[ -f $1 ]]; then cat "$1"; fi; }
stat() { if [[ $1 = -c && $2 = %u ]]; then printf '0\\n'; else command stat "$@"; fi; }
valid_server_image() { [[ $1 = ghcr.io/heey-global/verity/verity-server@sha256:* ]]; }
verity_pairing_ipv4_addresses() { printf '192.0.2.1\\n'; }
STATE_DIR=$VERITY_RESTORE_TEST_STATE
PROJECT_PATH="$STATE_DIR/compose-project"
SERVER_REPO=ghcr.io/heey-global/verity/verity-server
MANAGED_DEPLOYMENT_VOLUME=verity-managed-deployment
opt_restore=$VERITY_RESTORE_TEST_SOURCE
opt_restore_action=trial
opt_restore_repository=${repository}
opt_restore_snapshot=7
opt_restore_format=2
opt_restore_kind=scheduled
opt_restore_new_identity=0
opt_restore_keep_none=0
opt_restore_secrets_stdin=1
opt_restore_keep_devices=()
opt_backup_dir=''
opt_project=''
opt_image=ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}
opt_tag=latest
restore_activation=0
source "$VERITY_RESTORE_TEST_INSTALLER"
verity_restore_install
`;
  try {
    const child = spawn('/bin/bash', ['-c', script], {
      env: {
        ...process.env,
        PATH: bin + ':' + process.env.PATH,
        VERITY_SYSTEMD_RUN_DIR: join(root, 'no-systemd'),
        VERITY_RESTORE_TEST_STATE: state,
        VERITY_RESTORE_TEST_SOURCE: source,
        VERITY_RESTORE_TEST_INSTALLER: resolve('deploy/bin/verity-restore-install'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.stdin.end('private-recovery\nprivate-master\n');
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 0, output);
    const calls = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(calls.filter((args) => args[0] === 'run').length, 4);
    assert.ok(!JSON.stringify(calls).includes('private-recovery'));
    assert.ok(!JSON.stringify(calls).includes('private-master'));
    assert.ok(!JSON.stringify(calls).includes('dst=/restore-live'));
    assert.ok(JSON.stringify(calls).includes(`src=${source},dst=${source},readonly`));
    const job = JSON.parse(await readFile(join(state, 'restore/job'), 'utf8'));
    assert.deepEqual(job.selection, {
      source,
      repository,
      format: 2,
      sequence: 7,
      kind: 'scheduled',
      newIdentity: false,
    });
    assert.equal(job.phase, 'trial');
    // Before acceptance the operator learns which stored secrets will not come back.
    assert.match(output, /2 secret\(s\) stored in Verity have no backed-up key/);
    const before = await readFile(log, 'utf8');
    const mismatch = spawn(
      '/bin/bash',
      ['-c', script.replace('opt_restore_snapshot=7', 'opt_restore_snapshot=8')],
      {
        env: {
          ...process.env,
          PATH: bin + ':' + process.env.PATH,
          VERITY_SYSTEMD_RUN_DIR: join(root, 'no-systemd'),
          VERITY_RESTORE_TEST_STATE: state,
          VERITY_RESTORE_TEST_SOURCE: source,
          VERITY_RESTORE_TEST_INSTALLER: resolve('deploy/bin/verity-restore-install'),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let rejection = '';
    mismatch.stderr.on('data', (chunk) => (rejection += chunk));
    mismatch.stdin.end('private-recovery\nprivate-master\n');
    assert.equal(await new Promise((resolve) => mismatch.once('exit', resolve)), 1);
    assert.match(rejection, /snapshot differs from the active restore checkpoint/);
    assert.equal(await readFile(log, 'utf8'), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('accepting a restore mounts the restored Safe volume and reports its key', async () => {
  const root = await mkdtemp(join(tmpdir(), 'restore-accept-'));
  const state = join(root, 'state');
  const source = join(root, 'backup');
  const backups = join(root, 'backups');
  const bin = join(root, 'bin');
  const log = join(root, 'docker.log');
  const id = '33333333-3333-4333-8333-333333333333';
  const project = 'verity-restored-3333';
  await Promise.all([mkdir(state, { mode: 0o700 }), mkdir(source), mkdir(bin), mkdir(backups)]);
  await mkdir(join(state, 'restore', id, 'host'), { recursive: true, mode: 0o700 });
  await writeFile(join(state, 'restore', id, 'host', 'compose-project'), project + '\n');
  await writeFile(join(state, 'backup-dir'), backups + '\n');
  const image = 'ghcr.io/heey-global/verity/verity-server@sha256:' + 'b'.repeat(64);
  await writeFile(
    join(state, 'restore', 'job'),
    JSON.stringify({
      id,
      phase: 'promoted',
      verified: { image },
      selection: { source, repository: 'r1', sequence: 1, kind: 'manual', newIdentity: false },
    }),
  );
  const docker = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args)+'\\n');
if(args[0] === 'volume' && args[1] === 'create') process.exit(0);
if(args[0] === 'volume') process.exit(1);
if(args[0] === 'inspect') process.exit(1);
if(args[0] === 'create') { console.log('payload'); process.exit(0); }
if(args[0] === 'rm') process.exit(0);
if(args[0] === 'cp') {
  const dest = args[2];
  fs.mkdirSync(path.join(dest, 'deploy/bin'), {recursive:true});
  fs.mkdirSync(path.join(dest, 'deploy/host'), {recursive:true});
  fs.writeFileSync(path.join(dest, 'deploy/bin/verity-compose'), '', {mode:0o755});
  fs.writeFileSync(path.join(dest, 'deploy/docker-compose.yml'), '');
  fs.writeFileSync(path.join(dest, 'deploy/host/verity-backup-prerequisites'), '');
  process.exit(0);
}
if(args[0] !== 'run') process.exit(2);
let bytes = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => bytes += chunk);
process.stdin.on('end', () => {
 const jobPath = ${JSON.stringify(join(state, 'restore/job'))};
 const job = JSON.parse(fs.readFileSync(jobPath));
 const next = { promoted: 'accepting', accepting: 'accepted', accepted: 'accepted' };
 job.phase = next[job.phase];
 fs.writeFileSync(jobPath, JSON.stringify(job), {mode:0o600});
 fs.writeFileSync(${JSON.stringify(join(state, 'restore', id, 'safe-key'))}, JSON.stringify({status:'restored',secrets:2}));
 console.log(JSON.stringify(job));
});
`;
  await writeFile(join(bin, 'docker'), docker, { mode: 0o755 });
  const script = `set -euo pipefail
die() { printf '%s\\n' "$*" >&2; exit 1; }
read_state() { if [[ -f $1 ]]; then head -n1 "$1"; fi; }
stat() { if [[ $1 = -c && $2 = %u ]]; then printf '0\\n'; else command stat "$@"; fi; }
valid_server_image() { [[ $1 = ghcr.io/heey-global/verity/verity-server@sha256:* ]]; }
verity_pairing_ipv4_addresses() { printf '192.0.2.1\\n'; }
STATE_DIR=$VERITY_RESTORE_TEST_STATE
PROJECT_PATH="$STATE_DIR/compose-project"
SERVER_REPO=ghcr.io/heey-global/verity/verity-server
MANAGED_DEPLOYMENT_VOLUME=verity-managed-deployment
opt_restore=$VERITY_RESTORE_TEST_SOURCE
opt_restore_action=accept
opt_restore_repository=''
opt_restore_snapshot=''
opt_restore_kind=''
opt_restore_new_identity=0
opt_restore_keep_none=0
opt_restore_secrets_stdin=1
opt_restore_keep_devices=()
opt_backup_dir=''
opt_project=''
opt_image=${image}
opt_tag=latest
restore_activation=0
source "$VERITY_RESTORE_TEST_INSTALLER"
verity_restore_install
`;
  try {
    const child = spawn('/bin/bash', ['-c', script], {
      env: {
        ...process.env,
        PATH: bin + ':' + process.env.PATH,
        VERITY_SYSTEMD_RUN_DIR: join(root, 'no-systemd'),
        VERITY_RESTORE_TEST_STATE: state,
        VERITY_RESTORE_TEST_SOURCE: source,
        VERITY_RESTORE_TEST_INSTALLER: resolve('deploy/bin/verity-restore-install'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.stdin.end('private-recovery\nprivate-master\n');
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 0, output);
    const calls = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const volume = project + '_verity-agent-gateway-state';
    // Created as Compose names and labels it, so the stack adopts it on start.
    assert.deepEqual(
      calls.find((args) => args[0] === 'volume' && args[1] === 'create'),
      [
        'volume',
        'create',
        '--label',
        'com.docker.compose.project=' + project,
        '--label',
        'com.docker.compose.volume=verity-agent-gateway-state',
        volume,
      ],
    );
    const runs = calls.filter((args) => args[0] === 'run');
    assert.ok(runs.length > 0);
    for (const run of runs)
      assert.ok(run.includes('type=volume,src=' + volume + ',dst=/restore-gateway-state'));
    assert.ok(!JSON.stringify(calls).includes('private-recovery'));
    assert.match(output, /Secrets stored in Verity were restored\./);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
