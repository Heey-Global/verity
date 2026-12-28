#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { error as reportError } from 'node:console';
import {
  accessSync,
  constants,
  fstatSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { delimiter, resolve } from 'node:path';
import { clearInterval, setInterval } from 'node:timers';
import { URL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { configurePackageArtifacts } from './verity-package-artifacts.mjs';
import {
  npmInstallPlan,
  npmLockedPackages,
  npmProjectRoot,
  lockNpmProject,
  preserveNpmDependencies,
} from './verity-npm-preflight.mjs';
import {
  classifyInstall,
  configureReleaseDelay,
  detectReleaseDelay,
  effectiveInstallDirectory,
  supportsReleaseDelay,
} from './verity-package-policy.mjs';

const [manager, ...originalArgs] = process.argv.slice(2);
const verifyOnly = originalArgs.includes('--verity-verify-only');
const prepareOnly = originalArgs.includes('--verity-prepare-only');
const filteredArgs = originalArgs.filter(
  (arg) => !['--verity-verify-only', '--verity-prepare-only'].includes(arg),
);
// An older wrapper receiving only this unknown flag cannot accidentally install.
const args = prepareOnly && filteredArgs.length === 0 ? ['ci'] : filteredArgs;

function run(executable, childArgs, environment, lockFd) {
  const storage = process.env.VERITY_DEPENDENCY_STORAGE_FD === '4';
  if (storage) {
    if (!fstatSync(4).isFile()) throw new Error('Dependency capacity holder is unavailable.');
    const preload = fileURLToPath(
      new URL('./verity-dependency-storage-preload.mjs', import.meta.url),
    );
    environment = {
      ...environment,
      VERITY_DEPENDENCY_STORAGE_FD: '4',
      VERITY_DEPENDENCY_STORAGE_LEASE_ID: process.env.VERITY_DEPENDENCY_STORAGE_LEASE_ID,
      VERITY_DEPENDENCY_PREPARATION_FD: lockFd === undefined ? undefined : '3',
      NODE_OPTIONS: `${environment.NODE_OPTIONS ?? ''} --import=${JSON.stringify(preload)}`.trim(),
    };
  }
  return new Promise((done, reject) => {
    const child = spawn(executable, childArgs, {
      stdio: storage
        ? ['inherit', 'inherit', 'inherit', lockFd ?? 'ignore', 4]
        : lockFd === undefined
          ? 'inherit'
          : ['inherit', 'inherit', 'inherit', lockFd],
      env: environment,
    });
    const signals = ['SIGINT', 'SIGTERM'];
    let cancelled;
    const handlers = signals.map((signal) => () => {
      cancelled = signal;
      child.kill(signal);
    });
    signals.forEach((signal, index) => process.on(signal, handlers[index]));
    const cleanup = () =>
      signals.forEach((signal, index) => process.removeListener(signal, handlers[index]));
    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('exit', (code, signal) => {
      cleanup();
      done({ code, signal: cancelled ?? signal });
    });
  });
}

function realBinary() {
  const own = realpathSync(process.argv[1]);
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = resolve(directory, manager);
    try {
      accessSync(candidate, constants.X_OK);
      const real = realpathSync(candidate);
      if (real === own || real.startsWith('/opt/verity/package-managers/')) continue;
      return candidate;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  throw new Error(`${manager} is not installed`);
}

// The broker answers only after verification and any human decision, which can take
// minutes. Without output an agent reads the silence as a hang and kills the install,
// discarding the pending approval, so report progress while a request is open.
const HEARTBEAT_MS = /^[1-9][0-9]{0,6}$/u.test(process.env.VERITY_PACKAGE_BROKER_HEARTBEAT_MS ?? '')
  ? Number(process.env.VERITY_PACKAGE_BROKER_HEARTBEAT_MS)
  : 20_000;
const WAITING = {
  check: 'still waiting for the package installation decision',
  configured: 'still confirming package protection',
  verify: 'still verifying publication dates',
};

async function broker(body) {
  const started = Date.now();
  const heartbeat = setInterval(() => {
    const seconds = Math.round((Date.now() - started) / 1000);
    reportError(
      `verity: ${WAITING[body.action] ?? 'still waiting for the package broker'} (${seconds} s)… ` +
        'If an installation decision or release-age exception is pending, approve or cancel it in the Verity app.',
    );
  }, HEARTBEAT_MS);
  try {
    return await brokerRequest(body);
  } finally {
    clearInterval(heartbeat);
  }
}

async function brokerRequest(body) {
  const memory = process.env.VERITY_PROJECT_MEMORY_URL ?? '';
  if (!/\/internal\/project\/memory$/u.test(memory))
    throw new Error(
      'Package installation requires the project broker; restore sandbox provisioning.',
    );
  const capability = readFileSync(
    process.env.VERITY_GH_BROKER_CAPABILITY_FILE ?? '/run/verity/gh-token-capability',
    'utf8',
  ).trim();
  if (!capability) throw new Error('The package broker capability is empty.');
  const url = new URL(memory.replace(/\/internal\/project\/memory$/u, '/internal/package-install'));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid package broker URL.');
  const payload = JSON.stringify({ ...body, sessionId: process.env.VERITY_SESSION_ID });
  // Human decisions use the relay's permission deadline, rather than fetch's
  // five-minute response-header timeout.
  return new Promise((resolveResponse, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${capability}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          data += chunk;
          if (data.length > 65_536)
            request.destroy(new Error('Package broker response is too large.'));
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            const result = JSON.parse(data);
            if (result?.status === 'awaiting_approval' || result?.action === 'awaiting_approval') {
              const pending =
                body.action === 'verify' ? 'npm release-age exception' : 'package installation';
              throw new Error(
                `The ${pending} is awaiting approval in Verity. Resolve the existing request before retrying.`,
              );
            }
            if ((response.statusCode ?? 500) >= 400)
              throw new Error(result.error ?? `Package broker returned ${response.statusCode}`);
            resolveResponse(result);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
}

function displayCommand(manager, args) {
  let hideNext = false;
  const safe = args.map((arg) => {
    if (hideNext) {
      hideNext = false;
      return '[redacted]';
    }
    if (/^--[^=]*(?:token|password|credential|auth)[^=]*(?:=|$)/iu.test(arg)) {
      if (arg.includes('=')) return arg.slice(0, arg.indexOf('=') + 1) + '[redacted]';
      hideNext = true;
      return arg;
    }
    return arg.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+(?::[^\s/@]*)?@/giu, '$1[redacted]@');
  });
  return [manager, ...safe].join(' ');
}

async function main() {
  if (
    prepareOnly &&
    (manager !== 'npm' || !process.env.VERITY_SESSION_ID || filteredArgs.length > 0 || verifyOnly)
  )
    throw new Error('Protection setup requires a managed npm preparation invocation.');
  if (verifyOnly && (manager !== 'npm' || !process.env.VERITY_SESSION_ID || args[0] !== 'ci'))
    throw new Error('Read-only verification requires a managed npm ci invocation.');
  const executable = realBinary();
  const environment = { ...process.env };
  // Tokens are issued for one checked command, never inherited by another install.
  delete environment.VERITY_PACKAGE_INSTALL_TOKEN;
  // The dependency helper's follow-up check presents the approval of the install it
  // prepared, so the same release-age exception is not asked for twice. Both belong
  // to this invocation only; a nested npm must neither redeem nor record them.
  // A malformed token must fall back to a card, not fail the request's validation.
  const approvalToken = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(
    process.env.VERITY_NPM_EXCEPTION_APPROVAL_TOKEN ?? '',
  )
    ? process.env.VERITY_NPM_EXCEPTION_APPROVAL_TOKEN
    : undefined;
  const approvalFile = process.env.VERITY_NPM_EXCEPTION_APPROVAL_FILE;
  delete environment.VERITY_NPM_EXCEPTION_APPROVAL_TOKEN;
  delete environment.VERITY_NPM_EXCEPTION_APPROVAL_FILE;
  let invocation = args;
  let installInput;
  let npmPlan;
  let npmDirectory;
  let installationLock;
  let minimumAgeDays = 3;
  // Image builds and interactive shells have no session to raise a card on.
  if (process.env.VERITY_SESSION_ID && classifyInstall(manager, args)) {
    const version = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 15_000 });
    let supported = version.status === 0 && supportsReleaseDelay(manager, version.stdout.trim());
    const directory = effectiveInstallDirectory(manager, args, process.cwd());
    if (manager === 'npm') {
      for (let i = 0; i < args.length && args[i] !== '--'; i++) {
        const [key, inline] = args[i].split('=', 2);
        if (key === '--userconfig' || key === '--globalconfig') {
          const value = inline ?? args[++i];
          if (!value) throw new Error(`Missing value for ${key}.`);
          const name = key === '--userconfig' ? 'npm_config_userconfig' : 'npm_config_globalconfig';
          environment[name] = resolve(process.cwd(), value);
          environment[name.toUpperCase()] = environment[name];
        }
      }
      npmPlan = npmInstallPlan(args, directory, environment);
      npmDirectory = directory;
      npmPlan.root = npmProjectRoot(executable, directory, environment, args);
      const expectedRoot = environment.VERITY_EXPECTED_NPM_PROJECT_ROOT;
      if ((prepareOnly || verifyOnly) && expectedRoot && expectedRoot !== npmPlan.root)
        throw new Error(
          'npm resolved a different workspace root. Select the directory that owns the npm lockfile.',
        );

      installationLock = await lockNpmProject(npmPlan.root, environment);
      delete environment.VERITY_NPM_LOCK_FD;
    }
    if (manager === 'bun') {
      delete environment.VERITY_BUN_CONFIG_FILE;
      for (let i = 0; i < args.length && args[i] !== '--'; i++) {
        const [flag, inline] = args[i].split('=', 2);
        if (flag === '--config' || flag === '-c') {
          const value = inline ?? args[++i];
          if (!value) throw new Error('Missing Bun configuration path.');
          environment.VERITY_BUN_CONFIG_FILE = resolve(directory, value);
        }
      }
    }
    if (manager === 'uv') {
      delete environment.VERITY_UV_CONFIG_FILE;
      for (let i = 0; i < args.length && args[i] !== '--'; i++) {
        const [flag, inline] = args[i].split('=', 2);
        if (flag === '--config-file') {
          const value = inline ?? args[++i];
          if (!value) throw new Error('Missing uv configuration path.');
          environment.VERITY_UV_CONFIG_FILE = resolve(directory, value);
        }
      }
    }
    if (supported && ['npm', 'pnpm', 'yarn'].includes(manager)) {
      const key = { npm: 'min-release-age', pnpm: 'minimumReleaseAge', yarn: 'npmMinimalAgeGate' }[
        manager
      ];
      const config = spawnSync(executable, ['config', 'get', key], {
        cwd: directory,
        env: environment,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (config.status !== 0)
        throw new Error('Could not read effective package-manager configuration.');
      environment.VERITY_NATIVE_RELEASE_AGE = config.stdout.trim();
    }
    // Keep pip's default registry and credential configuration in place. Selecting
    // a new PIP_CONFIG_FILE would suppress its existing user configuration.
    if (supported && manager === 'pip' && !environment.PIP_UPLOADED_PRIOR_TO) {
      const config = spawnSync(executable, ['config', 'list'], {
        cwd: directory,
        env: environment,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (config.status !== 0) throw new Error('Could not read effective pip configuration.');
      const ages = new Map();
      for (const line of config.stdout.split('\n')) {
        const match = line.match(/^(global|install|:env:)\.uploaded-prior-to=(.*)$/u);
        if (match) ages.set(match[1], match[2].replace(/^(['"])(.*)\1$/u, '$2'));
      }
      const nativeAge = ages.get(':env:') ?? ages.get('install') ?? ages.get('global');
      if (nativeAge !== undefined) environment.PIP_UPLOADED_PRIOR_TO = nativeAge;
    }
    const policyDirectory = npmPlan?.root ?? directory;
    let detection = detectReleaseDelay(
      manager,
      policyDirectory,
      environment,
      version.stdout.trim(),
    );
    supported = supported && detection.setupSupported !== false;
    const input = {
      manager,
      command: displayCommand(manager, args),
      supported,
      protected: supported && detection.protected,
      configFile: detection.path,
    };
    const decision = verifyOnly
      ? { action: 'continue' }
      : await broker({ action: 'check', ...input });
    if (decision.action === 'cancel')
      throw new Error(
        'Dependency installation was cancelled in the Verity app or the session lost its authorization.',
      );
    if (!['continue', 'configure'].includes(decision.action))
      throw new Error('Invalid package installation decision.');
    if (decision.action === 'configure') {
      detection = configureReleaseDelay(
        manager,
        policyDirectory,
        version.stdout.trim(),
        environment,
      );
      if (!detection.protected)
        throw new Error('Could not verify the 3-day delay; installation remains blocked.');
      const confirmed = await broker({
        action: 'configured',
        ...input,
        protected: true,
        configFile: detection.path,
        setupToken: decision.setupToken,
      });
      if (confirmed.action !== 'continue')
        throw new Error('Package protection could not be confirmed.');
    }
    // Apply the project file's age without hiding pip's other configuration files.
    const configuredValue = detection.value?.replace(/^(['"])(.*)\1$/u, '$2');
    if (supported && manager === 'pip' && detection.protected)
      environment.PIP_UPLOADED_PRIOR_TO = configuredValue;
    if (supported && manager === 'npm' && detection.protected)
      environment.npm_config_min_release_age = configuredValue;
    if (supported && manager === 'yarn' && detection.protected)
      environment.YARN_NPM_MINIMAL_AGE_GATE = configuredValue;
    if (supported && manager === 'pnpm' && detection.protected)
      environment.npm_config_minimum_release_age = configuredValue;
    if (supported && manager === 'uv' && detection.protected)
      environment.UV_EXCLUDE_NEWER = configuredValue;
    if (manager === 'npm') {
      installInput = { ...input, protected: supported && detection.protected };
      // Native defaults and project policy may be stricter than three days.
      minimumAgeDays = Math.max(3, Number(configuredValue) || 0);
      for (let i = 0; i < args.length; i++) {
        const [key, value] = args[i].split('=', 2);
        if (key === '--min-release-age')
          minimumAgeDays = Math.max(minimumAgeDays, Number(value ?? args[++i]) || 0);
      }
      environment.npm_config_min_release_age = String(minimumAgeDays);
    }
  }
  let installToken;
  if (prepareOnly) {
    installationLock?.release();
    return;
  }
  delete environment.VERITY_NPM_LOCK_FD;
  try {
    if (npmPlan) {
      if (npmPlan.resolveArgs) {
        reportError(
          'verity: resolving npm lockfile without installing packages or running scripts…',
        );
        const resolutionEnvironment = { ...environment };
        const resolution = configurePackageArtifacts(
          manager,
          npmPlan.resolveArgs,
          resolutionEnvironment,
        );
        let result;
        try {
          result = await run(
            executable,
            resolution.args,
            resolutionEnvironment,
            installationLock?.fd,
          );
        } finally {
          resolution.cleanup();
        }
        if (result.code !== 0 || result.signal) {
          process.exitCode =
            result.signal === 'SIGINT' ? 130 : result.signal ? 143 : (result.code ?? 1);
          return;
        }
      }
      if (npmProjectRoot(executable, npmDirectory, environment, args) !== npmPlan.root)
        throw new Error(
          'npm project root changed during resolution; retry with the current project.',
        );
      const lock = npmLockedPackages(npmPlan.root);
      reportError(
        `verity: checking publication dates for ${lock.packages.length} pinned npm versions (including cached packages)…`,
      );
      const checked = await broker({
        action: 'verify',
        ...installInput,
        packages: lock.packages,
        ...(lock.path === resolve(npmPlan.root, 'package-lock.json')
          ? { lockHash: createHash('sha256').update(lock.source).digest('hex') }
          : {}),
        minimumAgeDays,
        ...(approvalToken ? { approvalToken } : {}),
        // Requested by the dependency helper; ordinary installs mint no follow-up token.
        ...(approvalFile ? { issueApprovalToken: true } : {}),
      });
      if (checked.action === 'cancel' && Array.isArray(checked.violations))
        reportError('verity: ' + checked.violations.join('\n'));
      if (checked.action === 'cancel')
        throw new Error(
          'npm release-age exception was cancelled in the Verity app or the session lost its authorization; installation remains blocked.',
        );
      if (checked.action !== 'continue' || typeof checked.installToken !== 'string')
        throw new Error(
          'npm release-age verification was not approved; installation remains blocked.',
        );
      installToken = checked.installToken;
      // Best effort: without the record the follow-up check simply asks again.
      if (approvalFile && typeof checked.approvalToken === 'string')
        try {
          // The helper removed this path; never follow or replace what appeared since.
          writeFileSync(approvalFile, checked.approvalToken, { mode: 0o600, flag: 'wx' });
        } catch (error) {
          reportError(`verity: could not record the release-age approval: ${error.message}`);
        }
      environment.VERITY_PACKAGE_INSTALL_TOKEN = installToken;
      const selectedLock = npmLockedPackages(npmPlan.root);
      if (selectedLock.path !== lock.path || selectedLock.source !== lock.source)
        throw new Error(
          'npm lockfile changed during verification; retry with the current lockfile.',
        );
      if (verifyOnly || !npmPlan.installArgs) return;
      invocation = npmPlan.installArgs;
      const dryRunFlags = [];
      for (let i = 1; i < invocation.length; i++) {
        const [key, inline] = invocation[i].split('=', 2);
        if (['--userconfig', '--globalconfig', '--prefix', '--location'].includes(key)) {
          dryRunFlags.push(invocation[i]);
          if (inline === undefined) dryRunFlags.push(invocation[++i]);
        } else if (['--dry-run', '--no-dry-run'].includes(key)) {
          dryRunFlags.push(invocation[i]);
          if (inline === undefined && ['true', 'false'].includes(invocation[i + 1]))
            dryRunFlags.push(invocation[++i]);
        }
      }
      const dryRunEnvironment = { ...environment, npm_config_workspaces: 'false' };
      delete dryRunEnvironment.npm_config_workspace;
      delete dryRunEnvironment.NPM_CONFIG_WORKSPACE;
      const dryRun = spawnSync(executable, ['config', 'get', 'dry-run', ...dryRunFlags], {
        cwd: npmPlan.root,
        env: dryRunEnvironment,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (dryRun.status !== 0 || !['true', 'false'].includes(dryRun.stdout.trim()))
        throw new Error('Could not read effective npm dry-run configuration.');
      if (dryRun.stdout.trim() !== 'true') {
        const recovery = preserveNpmDependencies(npmPlan.root);
        if (recovery)
          reportError(
            `verity: preserved existing dependency files at ${recovery} before installing the frozen tree.`,
          );
      }
    }
    const artifacts = configurePackageArtifacts(manager, invocation, environment);
    process.once('exit', artifacts.cleanup);
    let result;
    try {
      result = await run(executable, artifacts.args, environment, installationLock?.fd);
    } finally {
      artifacts.cleanup();
      process.removeListener('exit', artifacts.cleanup);
    }
    process.exitCode = result.signal === 'SIGINT' ? 130 : result.signal ? 143 : (result.code ?? 1);
  } finally {
    try {
      if (installToken) {
        const completed = await broker({ action: 'complete', ...installInput, installToken });
        if (completed.action !== 'complete') {
          reportError('Could not close the npm installation grant.');
          process.exitCode ||= 1;
        }
      }
    } catch (error) {
      reportError(`Could not close the npm installation grant: ${error.message}`);
      process.exitCode ||= 1;
    } finally {
      installationLock?.release();
    }
  }
}

main().catch((error) => {
  reportError(`verity: ${error.message}`);
  process.exitCode = 1;
});
