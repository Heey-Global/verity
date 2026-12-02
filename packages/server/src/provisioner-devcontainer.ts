import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DEVCONTAINER_ROOT_USER_WARNING } from '@verity/events';
import {
  topLevelStringArray,
  topLevelJsonValue,
  topLevelObjectSource,
  devcontainerPropertyKeys,
} from './devcontainer-json.js';

const UNSUPPORTED_DEVCONTAINER_RUNTIME_KEYS = [
  'capAdd',
  'containerEnv',
  'containerUser',
  'init',
  'initializeCommand',
  'onCreateCommand',
  'overrideCommand',
  'postAttachCommand',
  'privileged',
  'remoteEnv',
  'runArgs',
  'runServices',
  'securityOpt',
  'updateContentCommand',
  'waitFor',
  'workspaceMount',
];

/** Recursively enumerate every file under `dir` (relative POSIX paths, sorted)
 *  paired with its raw byte contents. Deterministic across platforms: entries
 *  are name-sorted at every level and path separators normalized to `/` so the
 *  hash is stable regardless of readdir order or host OS. Symlinks are REFUSED,
 *  not followed (audit M10): this reads an untrusted repo's `.devcontainer`, and a
 *  symlink there could point the server-side read at a host path outside the clone
 *  (e.g. `/etc`, the secrets dir). A symlink entry throws loudly rather than
 *  dereferencing. */
function collectDirFiles(dir: string): Array<{ path: string; content: Buffer }> {
  const out: Array<{ path: string; content: Buffer }> = [];
  const walk = (current: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const abs = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(
          `verity: refusing to follow a symlink in an untrusted clone: ${relative(dir, abs).split(sep).join('/')}`,
        );
      }
      if (entry.isDirectory()) {
        walk(abs);
      } else {
        out.push({
          path: relative(dir, abs).split(sep).join('/'),
          content: readFileSync(abs),
        });
      }
    }
  };
  walk(dir);
  return out;
}

/** Read a file from an untrusted clone, refusing to follow a symlink at the final
 *  component (audit M10) — an `lstat` guard before the read so a repo cannot alias
 *  e.g. `.devcontainer/devcontainer.json` to a host-side file. Throws `ELOOP`-style
 *  on a symlink; passes ENOENT/ENOTDIR through so callers keep their absent-file
 *  handling. */
function readFileNoFollow(path: string): string {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) {
    throw new Error(`verity: refusing to follow a symlink in an untrusted clone: ${path}`);
  }
  return readFileSync(path, 'utf8');
}

/** Content hash over `(the .devcontainer/ directory contents + the resolved base
 *  image ref)` → the 12-hex-char suffix of the derived image tag (ADR 0003 R3.1).
 *
 *  Inputs mixed in, in order, each length-prefixed so distinct inputs can't
 *  collide by concatenation: the base image ref, then (when provided) the bundled
 *  Feature's content identity, then for every file (sorted by relative path) its
 *  path and its bytes. Same devcontainer + same base + same feature identity ⇒
 *  cache hit; editing any file OR a base-image rollout OR a Feature content
 *  change ⇒ different hash ⇒ rebuild. The `featureIdentity` is optional and
 *  mixed in only when provided. The build-policy version invalidates images
 *  produced before project filesystem confinement. Exported for direct
 *  behaviour-driven testing. */
export function devcontainerContentHash(
  devcontainerDir: string,
  baseImageRef: string,
  featureIdentity?: string,
): string {
  const hash = createHash('sha256');
  const mix = (label: string, value: string | Buffer): void => {
    const buf = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
    hash.update(`${label}:${String(buf.length)}:`);
    hash.update(buf);
    hash.update('\n');
  };
  // Images built before filesystem confinement must not survive as cache hits.
  mix('policy', 'project-build-boundary-v1');
  mix('base', baseImageRef);
  if (featureIdentity !== undefined) {
    mix('feature', featureIdentity);
  }
  for (const file of collectDirFiles(devcontainerDir)) {
    mix('path', file.path);
    mix('file', file.content);
  }
  return hash.digest('hex').slice(0, 12);
}

/** Keys that can point a devcontainer build at bytes outside `.devcontainer/`.
 *  `build.dockerfile`/`build.context` are the current spelling, `dockerFile`
 *  and `context` the top-level legacy one the devcontainer CLI still honours;
 *  both have to be checked or the legacy form is a silent hole. `dockerFile`
 *  inside `build` is not a spelling the CLI reads, and is listed anyway so the
 *  answer does not depend on that staying true. */
const DEVCONTAINER_BUILD_PATH_KEYS = ['dockerfile', 'dockerFile', 'context'] as const;
const DEVCONTAINER_LEGACY_BUILD_PATH_KEYS = ['dockerFile', 'context'] as const;

/** Whether the image this `.devcontainer/` describes is fully determined by the
 *  directory {@link devcontainerContentHash} covers.
 *
 *  `devcontainer.json` may point the build outside that directory:
 *  `"context": ".."` is the documented way to COPY repository files into the
 *  image, and `"dockerfile": "../Dockerfile"` moves the recipe itself out. Those
 *  bytes are build inputs the content hash never reads. The derived tag then
 *  stays constant while the image the repository asks for changes, the cache
 *  check finds that tag, and every later provision runs an image built from an
 *  older commit — with nothing in the failure that names the cache as the
 *  reason. A repository that bakes a checked-in script into its image and
 *  verifies the baked copy against the checkout in `postCreateCommand` fails
 *  that check on every provision and every repair, forever.
 *
 *  Absent keys are confined: the spec defaults `context` to the directory
 *  holding `devcontainer.json`, and an `image`-only devcontainer reads no
 *  context at all. Anything this cannot resolve to a path — a non-string value,
 *  a `${localWorkspaceFolder}`-style variable, a compose file naming services
 *  this runtime does not model — counts as NOT confined. A misread here is the
 *  difference between one redundant build and a permanently stale image, and
 *  only one of those announces itself. */
export function devcontainerBuildInputsConfined(devcontainerDir: string): boolean {
  const raw = readDevcontainerJson(devcontainerDir);
  if (raw === undefined) return true;
  // Compose is not in UNSUPPORTED_DEVCONTAINER_RUNTIME_KEYS, so such a config
  // does reach this point. Its files and services are a build shape this
  // runtime does not model at all; nothing here can say where it reads from.
  if (topLevelJsonValue(raw, 'dockerComposeFile') !== undefined) return false;
  const candidates: Array<{ kind: string; value?: string } | undefined> = [];
  const buildSource = topLevelObjectSource(raw, 'build');
  if (buildSource === undefined) {
    // `build` present but unreadable as an object — resolve nothing, trust nothing.
    if (topLevelJsonValue(raw, 'build') !== undefined) return false;
  } else {
    // `build.options` is forwarded to `docker build` verbatim, so it can carry
    // `-f ../Dockerfile` or `--build-context src=../` — paths in argv positions
    // this does not parse. Its mere presence means the inputs are unknown.
    if (topLevelJsonValue(buildSource, 'options') !== undefined) return false;
    for (const key of DEVCONTAINER_BUILD_PATH_KEYS) {
      candidates.push(topLevelJsonValue(buildSource, key));
    }
  }
  for (const key of DEVCONTAINER_LEGACY_BUILD_PATH_KEYS) {
    candidates.push(topLevelJsonValue(raw, key));
  }
  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    if (candidate.kind !== 'string' || candidate.value === undefined) return false;
    if (!pathWithin(devcontainerDir, candidate.value)) return false;
  }
  return localFeaturePathsConfined(devcontainerDir, raw);
}

/** A `features` key spelled as a relative path is a Feature built from the
 *  repository rather than pulled from a registry — another build input, on the
 *  same footing as the context. Registry refs (`ghcr.io/…`) name no local
 *  bytes and are already covered by the Feature identity mixed into the hash. */
function localFeaturePathsConfined(devcontainerDir: string, raw: string): boolean {
  const features = topLevelObjectSource(raw, 'features');
  if (features === undefined) {
    // A `features` value that is not an object is a shape this cannot read.
    return topLevelJsonValue(raw, 'features') === undefined;
  }
  for (const ref of devcontainerPropertyKeys(features)) {
    const local = ref.startsWith('./') || ref.startsWith('../') || isAbsolute(ref);
    if (!local && !ref.includes('${')) continue;
    if (!pathWithin(devcontainerDir, ref)) return false;
  }
  return true;
}

/** Whether `value`, read as a path relative to `dir`, stays inside `dir`.
 *  Variable references are unresolvable here and reported as outside.
 *  Symlinks are not resolved and do not need to be: `collectDirFiles` refuses
 *  any symlink under `.devcontainer/` before this is ever consulted, so a path
 *  that reads as inside cannot secretly resolve out. */
function pathWithin(dir: string, value: string): boolean {
  if (value.includes('${')) return false;
  const rel = relative(dir, resolve(dir, value));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** Sanitize an `(owner, repo)` pair into the derived-tag repository name
 *  `verity-devc-<owner>-<repo>`. Docker tags allow `[a-zA-Z0-9._-]`; any other
 *  char in owner/repo is replaced with `-` and the result lowercased so the tag
 *  is always valid regardless of the GitHub slug. */
export function devcontainerImageTag(owner: string, repo: string, hash12: string): string {
  const clean = (s: string): string => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  return `${DEVCONTAINER_IMAGE_PREFIX}${clean(owner)}-${clean(repo)}:${hash12}`;
}

/** Repository-name prefix of every image {@link devcontainerImageTag} mints.
 *  Exported because the disk GC (`docker-gc.ts`) selects images to retire by this
 *  prefix: `resolveOrBuildImage` is a content-addressed cache that only ever ADDS
 *  tags (a new base image or an edited `.devcontainer/` yields a new hash, and the
 *  superseded tag is never referenced again), so something has to own the other
 *  half of that lifecycle. The prefix lives here, next to the tagger, so the two
 *  cannot drift into a GC that silently matches nothing.
 *
 *  The app mirrors this literal in `packages/mobile/src/ui/devcontainerImage.ts`
 *  to decide whether a project has a build of its own to redo (the "Rebuild
 *  image" action). It cannot import it — the mobile core does not depend on the
 *  server — so the value is pinned by a test here. Change one, change all three. */
export const DEVCONTAINER_IMAGE_PREFIX = 'verity-devc-';

/** Where a Node project's dependencies are mounted from their own volume. */
export const NODE_MODULES_TARGET = '/work/node_modules';

/**
 * gVisor mount hint giving the sandbox exclusive access to its node_modules
 * volume (`runsc/boot/mount_hints.go`: `share=container` maps to
 * `FileAccessExclusive`). Shared access revalidates every cached dentry against
 * the host on each lookup, which is what made dependency-heavy commands several
 * times slower under runsc than runc; exclusive access lets the Sentry trust its
 * own cache. That is sound only because nothing outside this container writes
 * the volume — the Server reads workspace packages from the clone, never from
 * here. A hint missing any field is ignored by runsc, so all three go together.
 */
export function nodeModulesMountHint(mountpoint: string): Record<string, string> {
  const prefix = 'dev.gvisor.spec.mount.node-modules';
  return {
    [`${prefix}.source`]: mountpoint,
    [`${prefix}.type`]: 'bind',
    [`${prefix}.share`]: 'container',
  };
}

/**
 * The keys in `<dir>/devcontainer.json` this runtime refuses to honour, empty
 * when the file is one Verity can provision from.
 *
 * Exported for the repo's own `.devcontainer/`, which this server provisions
 * every session in: nothing else parses that file before a provision attempt,
 * so a stray comma or a rejected key would break every session for the repo
 * with no earlier signal. `provisioner.test.ts` runs this over it.
 */
export function unsupportedDevcontainerRuntimeKeys(devcontainerDir: string): string[] {
  let raw: string;
  try {
    raw = readFileNoFollow(join(devcontainerDir, 'devcontainer.json'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  const keys = devcontainerPropertyKeys(raw);
  const unsupported = UNSUPPORTED_DEVCONTAINER_RUNTIME_KEYS.filter((key) => keys.has(key));
  for (const key of ['remoteUser', 'postCreateCommand'] as const) {
    const value = topLevelJsonValue(raw, key);
    if (value !== undefined && value.kind !== 'string') {
      unsupported.push(`${key} (${value.kind})`);
    }
  }
  unsupported.push(...devcontainerMountBinds(raw).unsupported);
  return unsupported;
}

interface DevcontainerRuntimeSettings {
  remoteUser?: string;
  postCreateCommand?: string;
  binds?: string[];
}

export function devcontainerRuntimeSettings(devcontainerDir: string): DevcontainerRuntimeSettings {
  const raw = readDevcontainerJson(devcontainerDir);
  if (raw === undefined) return {};
  return {
    ...topLevelStringSetting(raw, 'remoteUser', devcontainerDir),
    ...topLevelStringSetting(raw, 'postCreateCommand', devcontainerDir),
    ...devcontainerMountSettings(raw),
  };
}

export function devcontainerProvisionWarning(settings: DevcontainerRuntimeSettings): string | null {
  if (settings.remoteUser?.toLowerCase() === 'root') {
    return DEVCONTAINER_ROOT_USER_WARNING;
  }
  return null;
}

/**
 * ADR 0006 D1. Two ways to satisfy the in-sandbox anti-forgery boundary:
 * Verity's own managed default image (known-good by construction), or ANY image
 * that passed `attestRunnerSupervisorBoundary` in `runner-boundary-attestation.ts` — trusted host-side evidence checks the
 * properties D1 actually names (non-root agent, reserved supervisor UID/GID the
 * agent does not hold, no-new-privileges in effect, root-owned supervisor
 * binaries). Deployment-level relaxations still veto both: added capabilities or
 * `no-new-privileges` opt-out break the boundary regardless of the image.
 *
 * `attestedBoundary` omitted means "no attestation was run", which keeps the
 * identity-only behaviour for callers that cannot attest.
 */
export function runnerSupervisorBoundarySafe(args: {
  usesManagedDefaultImage: boolean;
  allowPrivilegeEscalation: boolean;
  capAdd?: readonly string[] | undefined;
  attestedBoundary?: boolean | undefined;
}): boolean {
  if (args.allowPrivilegeEscalation) return false;
  if (!args.usesManagedDefaultImage && args.attestedBoundary !== true) return false;
  return args.capAdd === undefined || args.capAdd.length === 0;
}

export function readDevcontainerJson(devcontainerDir: string): string | undefined {
  try {
    return readFileNoFollow(join(devcontainerDir, 'devcontainer.json'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

function topLevelStringSetting(
  raw: string,
  key: keyof DevcontainerRuntimeSettings,
  devcontainerDir: string,
): DevcontainerRuntimeSettings {
  const found = topLevelJsonValue(raw, key);
  const value = found?.kind === 'string' ? found.value : undefined;
  if (value === undefined) return {};
  const trimmed = value.trim();
  if (trimmed.length === 0) return {};
  if (key === 'remoteUser') return { remoteUser: trimmed };
  void devcontainerDir;
  return { postCreateCommand: trimmed };
}

function devcontainerMountSettings(raw: string): Pick<DevcontainerRuntimeSettings, 'binds'> {
  const parsed = devcontainerMountBinds(raw);
  return parsed.binds.length > 0 ? { binds: parsed.binds } : {};
}

function devcontainerMountBinds(raw: string): { binds: string[]; unsupported: string[] } {
  const value = topLevelJsonValue(raw, 'mounts');
  if (value === undefined) return { binds: [], unsupported: [] };
  if (value.kind !== 'array') return { binds: [], unsupported: [`mounts (${value.kind})`] };
  const mounts = topLevelStringArray(raw, 'mounts');
  if (mounts === undefined) return { binds: [], unsupported: ['mounts'] };
  const binds: string[] = [];
  for (const mount of mounts) {
    const bind = devcontainerMountBind(mount);
    if (bind === undefined) return { binds: [], unsupported: ['mounts'] };
    binds.push(bind);
  }
  return { binds, unsupported: [] };
}

function devcontainerMountBind(mount: string): string | undefined {
  const fields = new Map<string, string>();
  for (const part of mount.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) return undefined;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key.length === 0 || value.length === 0) return undefined;
    fields.set(key, value);
  }
  const unknown = [...fields.keys()].filter(
    (key) => !['source', 'src', 'target', 'dst', 'destination', 'type', 'readonly'].includes(key),
  );
  if (unknown.length > 0) return undefined;
  if (fields.get('type') !== 'volume') return undefined;
  const source = fields.get('source') ?? fields.get('src');
  const target = fields.get('target') ?? fields.get('dst') ?? fields.get('destination');
  if (source === undefined || target === undefined) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(source)) return undefined;
  const containerTarget = target
    .replaceAll('${containerWorkspaceFolder}', '/work')
    .replaceAll('${workspaceFolder}', '/work');
  if (!containerTarget.startsWith('/work/')) return undefined;
  if (
    containerTarget.includes('/../') ||
    containerTarget.endsWith('/..') ||
    containerTarget.includes('//') ||
    containerTarget.includes('\\') ||
    containerTarget.includes(':')
  ) {
    return undefined;
  }
  const readonly = fields.get('readonly');
  if (readonly !== undefined && readonly !== 'true' && readonly !== 'false') return undefined;
  return readonly === 'true' ? `${source}:${containerTarget}:ro` : `${source}:${containerTarget}`;
}

export function projectDevcontainerVolumeBind(projectId: string, bind: string): string {
  const separator = bind.indexOf(':');
  const source = bind.slice(0, separator);
  // Repository volume names are logical names, never authority to mount a
  // daemon resource belonging to the server or a different project.
  const digest = createHash('sha256')
    .update(JSON.stringify([projectId, source]))
    .digest('hex');
  return `verity-devc-volume-${digest}${bind.slice(separator)}`;
}
