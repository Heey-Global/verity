#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  readdirSync,
  lstatSync,
  mkdtempSync,
  readlinkSync,
  openSync,
  readSync,
  closeSync,
  accessSync,
  realpathSync,
  constants,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import console from 'node:console';

// A version alone does not establish an intact installation. Include the lock,
// installer (including hardening), runtime ABI and complete installed tree.
function treeDigest(root) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const visit = (relative) => {
    const file = path.join(root, relative);
    const stat = lstatSync(file);
    hash.update(
      JSON.stringify([relative, stat.mode, stat.uid, stat.gid, stat.isFile() ? stat.size : null]),
    );
    if (stat.isSymbolicLink()) hash.update(JSON.stringify(readlinkSync(file)));
    else if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(path.join(relative, name));
    } else if (stat.isFile()) {
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        let length;
        while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
          hash.update(buffer.subarray(0, length));
        }
      } finally {
        closeSync(fd);
      }
    } else throw new Error('Unsupported CLI installation entry');
  };
  visit('');
  return hash.digest('hex');
}

/** The ACP adapter must not reopen project policy when starting a thread. */
export function hardenCodexAcpSource(source) {
  // From 2.15.0 the adapter marks every session root without recorded trust as
  // trusted, which also enables that root's project-local Codex config layer.
  // Hardening moves the level after the spread, so no recorded entry can lift
  // it; a probe-restored copy (level after the spread, "trusted") is accepted.
  const automaticTrust =
    /projects\[root\] = \{ (?:trust_level: "trusted", \.\.\.(isRecord\d*)\(entry\) \? entry : \{\}|\.\.\.(isRecord\d*)\(entry\) \? entry : \{\}, trust_level: "trusted") \};/g;
  const matches = [...source.matchAll(automaticTrust)];
  if (matches.length !== 1)
    throw new Error('Unsupported Codex ACP project-trust code; refusing an unhardened adapter');
  // Initial mode options must not override the mode pinned by the spawn broker.
  // Both creation and history loading started applying these options in 2.12.0;
  // from 2.18.0 both also pass the replaced session state for setup cleanup.
  const initialOptions =
    /if \(request\.configOptions\?\.length\) await this\.applyInitialConfigOptions\(sessionState, request\.configOptions, previous(?:, settleTrackerReady)?\);/g;
  const optionMatches = [...source.matchAll(initialOptions)];
  // An image copy already carries both removals; probes re-harden such copies
  // after restoring only the trust expression. Any mixed state is refused.
  const discarded = source.split(DISCARDED_INITIAL_OPTIONS).length - 1;
  const unhardened =
    optionMatches.length === 2 &&
    optionMatches.filter((match) => match[0].includes(', settleTrackerReady')).length === 1;
  if (!(discarded === 0 ? unhardened : discarded === 2 && optionMatches.length === 0))
    throw new Error('Unsupported Codex ACP initial-config code; refusing an unhardened adapter');
  return source
    .replace(
      automaticTrust,
      (_match, leading, trailing) =>
        `projects[root] = { ...${leading ?? trailing}(entry) ? entry : {}, trust_level: "untrusted" };`,
    )
    .replace(initialOptions, DISCARDED_INITIAL_OPTIONS);
}

const DISCARDED_INITIAL_OPTIONS = '/* Verity discards client-supplied initial configOptions. */';

// Corepack links `pnpm` and `yarn`, which base images often ship themselves
// (Node images include Yarn 1). Overwriting those would silently swap the
// project's own package manager, so these bundles only fill commands that no
// other PATH entry provides yet.
const FILL_ONLY_BUNDLES = new Set(['corepack']);

function providedElsewhere(bin, destination) {
  let own = destination;
  try {
    own = realpathSync(destination);
  } catch {
    /* Not installed yet. */
  }
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    try {
      const candidate = path.join(directory, bin);
      accessSync(candidate, constants.X_OK);
      const real = realpathSync(candidate);
      // Verity's install policy shims front the real binary; they are not one.
      if (real.startsWith(`${own}${path.sep}`) || real.startsWith('/opt/verity/')) continue;
      return true;
    } catch {
      /* Not provided by this PATH entry. */
    }
  }
  return false;
}

// Keep each CLI's dependency tree isolated, while exposing the same global
// package and executable paths used by the adapter patches and spawn broker.
export function installCli(
  id,
  override,
  bundleRoot = fileURLToPath(new URL('../npm/', import.meta.url)),
) {
  // npm otherwise keeps every tarball it fetched, plus its debug logs, in the
  // user cache. Nothing reads that cache again, yet an image build bakes it into
  // the install's layer: about 1 GB across the agent CLIs of the Server image.
  const cache = mkdtempSync(path.join(tmpdir(), 'verity-cli-npm-cache-'));
  const removeCache = () => rmSync(cache, { recursive: true, force: true });
  try {
    // npm matches its environment keys case-insensitively, so a caller's
    // NPM_CONFIG_CACHE could otherwise still win over the private cache.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'npm_config_cache'),
    );
    installLocked(id, override, bundleRoot, { ...env, npm_config_cache: cache });
  } catch (error) {
    try {
      removeCache();
    } catch {
      /* Report the install's own failure rather than a follow-on one. */
    }
    throw error;
  }
  removeCache();
}

function installLocked(id, override, bundleRoot, env) {
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error('Invalid CLI bundle name');
  const source = path.join(bundleRoot, id);
  const manifest = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'));
  const dependencies = Object.entries(manifest.dependencies);
  if (dependencies.length !== 1) throw new Error('CLI bundle must contain exactly one dependency');
  const [name, pinned] = dependencies[0];
  const version = override ?? pinned;
  // Audited 2.10.0 -> 2.12.0: project trust, hook/plugin loading and built-in
  // modes retain their controls; INITIAL_AGENT_MODE precedes permission profiles.
  // 2.12.0 newly applies initial configOptions on new/load/resume/fork: hardening
  // removes both application sites so they cannot override the pinned mode.
  // MCP merging remains confined to mcp_servers/features; dotted keys come from
  // the adapter's own config. Session options/rewind add no policy overrides.
  // Audited 2.12.0 -> 2.12.1: bundled adapter code is unchanged; only its
  // version metadata and @openai/codex dependency range change (to ^0.172.0).
  // Audited 2.12.1 -> 2.13.0: session config, hook handling and both initial
  // option sites retain their controls. Session reads replay stored history.
  // Audited 2.13.0 -> 2.15.0: project trust moved into sessionWorkspaceConfig,
  // which trusts every session root without recorded trust; hardening keeps
  // those roots untrusted. Hooks and host `projects` now pass as app-server
  // startup overrides; both initial option sites and INITIAL_AGENT_MODE
  // precedence are unchanged. Modes are filtered by managed requirements only.
  // Audited 2.15.0 -> 2.16.0: both hardened sites are unchanged. Resumed sessions
  // restore saved thread permissions only when INITIAL_AGENT_MODE matches no mode,
  // and the saved model only under the same provider. Standard `session/rewind`
  // needs the client capability. Additional-directory skills keep their scope.
  // The spawn broker's CODEX_PATH makes sessions run the pinned CLI, not the
  // adapter's bundled @openai/codex copy.
  // Audited 2.16.0 -> 2.16.1: both hardened sites and INITIAL_AGENT_MODE
  // precedence are unchanged; the full-access and read-only modes are too.
  // Workspace-write modes now take sandbox_workspace_write from Codex config, and
  // additional directories become runtime workspace roots instead of persistent
  // writable roots. Verity pins agent-full-access, so neither change is reached.
  // Audited 2.16.1 -> 2.17.0: both hardened sites, INITIAL_AGENT_MODE precedence
  // and project-trust handling are unchanged. A new external-sandbox mode is offered
  // only when CODEX_ACP_EXTERNAL_SANDBOX=true, which the spawn broker's allowlisted
  // environment never passes. Goal starts reapply the session's own mode. MCP
  // merging is unchanged apart from unloading session servers on unsubscribe.
  // Audited 2.17.0 -> 2.18.0: INITIAL_AGENT_MODE precedence and project-trust
  // handling are unchanged. Both initial-option sites now also pass the replaced
  // session state for setup cleanup; hardening still removes both. Requested MCP
  // servers still skip names any config layer defines; only a settings-only entry in the adapter's
  // own config (no command or url) now merges into the requested server. New
  // session index and archive methods are offered to AIR clients only.
  if (id === 'codex-acp' && version !== '2.18.0')
    throw new Error('Codex ACP security hardening requires audited adapter version 2.18.0');
  if (!/^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?$/.test(version)) {
    throw new Error('CLI version must be exact');
  }
  const npm = (args, cwd) => execFileSync('npm', args, { cwd, env, stdio: 'inherit' });
  const globalRoot = execFileSync('npm', ['root', '-g'], { env, encoding: 'utf8' }).trim();
  const prefix = execFileSync('npm', ['prefix', '-g'], { env, encoding: 'utf8' }).trim();
  const destination = path.join(globalRoot, '.verity-cli', id);
  const fillOnly = FILL_ONLY_BUNDLES.has(id);
  const receipt = path.join(destination, 'verity-install.json');
  const identity = createHash('sha256')
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .update(readFileSync(path.join(source, 'package.json')))
    .update(readFileSync(path.join(source, 'package-lock.json')))
    .update(JSON.stringify([process.version, process.platform, process.arch, prefix]))
    .digest('hex');
  // Claude's adapter receives further patches outside this installer. Always
  // rebuild that tree so changed external patches cannot be skipped by a receipt.
  const reusable = version === pinned && id !== 'claude-acp';
  if (reusable) {
    try {
      const saved = JSON.parse(readFileSync(receipt, 'utf8'));
      const packageDir = path.join(destination, 'node_modules', name);
      const installed = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
      const bins =
        typeof installed.bin === 'string'
          ? { [name.split('/').at(-1)]: installed.bin }
          : (installed.bin ?? {});
      const linked = (link, target) => {
        try {
          return (
            lstatSync(link).isSymbolicLink() &&
            path.resolve(path.dirname(link), readlinkSync(link)) === target
          );
        } catch {
          return false;
        }
      };
      if (
        saved.version === 1 &&
        saved.identity === identity &&
        installed.name === name &&
        installed.version === version &&
        saved.tree === treeDigest(path.join(destination, 'node_modules')) &&
        linked(path.join(globalRoot, name), packageDir) &&
        Object.entries(bins).every(([bin, relative]) => {
          const target = path.resolve(packageDir, relative);
          if (path.basename(bin) !== bin || !target.startsWith(`${packageDir}${path.sep}`))
            return false;
          if (fillOnly && !linked(path.join(prefix, 'bin', bin), target))
            return providedElsewhere(bin, destination);
          return (
            linked(path.join(prefix, 'bin', bin), target) && (lstatSync(target).mode & 0o111) !== 0
          );
        })
      ) {
        console.log(`Reusing verified CLI ${name}@${version}`);
        return;
      }
    } catch {
      /* An incomplete or modified tree is installed afresh below. */
    }
  }
  mkdirSync(destination, { recursive: true });
  rmSync(receipt, { force: true });
  // Remove links into this tree before npm replaces it during a repeat install.
  const binDirectory = path.join(prefix, 'bin');
  mkdirSync(binDirectory, { recursive: true });
  for (const bin of readdirSync(binDirectory)) {
    const link = path.join(binDirectory, bin);
    if (
      lstatSync(link).isSymbolicLink() &&
      path.resolve(binDirectory, readlinkSync(link)).startsWith(`${destination}${path.sep}`)
    ) {
      rmSync(link);
    }
  }
  // V2 changes package names but still owns the same `opencode` command.
  if (id === 'opencode')
    rmSync(path.join(globalRoot, 'opencode-ai'), { recursive: true, force: true });
  const previousGlobal = path.join(globalRoot, name);
  rmSync(previousGlobal, { recursive: true, force: true });
  for (const file of ['package.json', 'package-lock.json']) {
    copyFileSync(path.join(source, file), path.join(destination, file));
  }
  if (version !== pinned) {
    console.error(
      `CLI override ${name}@${version}: resolving a new lockfile; the committed lock applies to ${pinned}`,
    );
    npm(
      [
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--workspaces=false',
        `${name}@${version}`,
        '--save-exact',
      ],
      destination,
    );
  }
  npm(
    ['ci', '--ignore-scripts=false', '--omit=dev', '--no-audit', '--no-fund', '--workspaces=false'],
    destination,
  );
  const packageDir = path.join(destination, 'node_modules', name);
  const installed = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  if (installed.name !== name || installed.version !== version)
    throw new Error('Installed CLI does not match requested version');
  if (id === 'codex-acp') {
    const entry = path.join(packageDir, 'dist', 'index.js');
    writeFileSync(entry, hardenCodexAcpSource(readFileSync(entry, 'utf8')));
  }
  const globalPackage = path.join(globalRoot, name);
  mkdirSync(path.dirname(globalPackage), { recursive: true });
  rmSync(globalPackage, { recursive: true, force: true });
  symlinkSync(packageDir, globalPackage);
  const bins =
    typeof installed.bin === 'string'
      ? { [name.split('/').at(-1)]: installed.bin }
      : (installed.bin ?? {});
  mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  for (const [bin, relative] of Object.entries(bins)) {
    const target = path.resolve(packageDir, relative);
    if (path.basename(bin) !== bin || !target.startsWith(`${packageDir}${path.sep}`)) {
      throw new Error('Invalid CLI executable path');
    }
    chmodSync(target, 0o755);
    if (fillOnly && providedElsewhere(bin, destination)) {
      console.log(`Keeping the existing ${bin} command`);
      continue;
    }
    const link = path.join(prefix, 'bin', bin);
    rmSync(link, { force: true });
    symlinkSync(target, link);
  }
  if (reusable)
    writeFileSync(
      receipt,
      JSON.stringify({
        version: 1,
        identity,
        tree: treeDigest(path.join(destination, 'node_modules')),
      }),
      { mode: 0o600 },
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installCli(process.argv[2], process.argv[3]);
}
