import type { DockerClient } from '../docker.js';
import { POSTGRES_IMAGE_LABEL, postgresMajorFromRef } from './postgres-image-ref.js';

/**
 * The PostgreSQL majors a Server release maintains (ADR 0008 D14, amended).
 *
 * A release used to carry exactly one pin, `org.verity.postgres-image`, and that pin was
 * the major new installs start on. The day that pin moved from 18 to 19, every installed
 * 18 host lost its maintenance: the only target on offer was a different major, which the
 * Updater rightly refuses to swap in. The catalog fixes that by carrying one digest per
 * SUPPORTED major, so the target is chosen by what a host actually runs, not by what a new
 * install would get.
 *
 * It is a second label rather than a new meaning for the first, because Updaters already
 * installed read `org.verity.postgres-image` as "the pin" and keep doing so; that label
 * still names the new-install image and still means the same thing to them.
 */
export const POSTGRES_SUPPORT_LABEL = 'org.verity.postgres-support';

export type PostgresSupportState = 'supported' | 'ending';

export interface PostgresSupportedMajor {
  readonly major: number;
  readonly support: PostgresSupportState;
  readonly image: string;
}

export interface PostgresSupportCatalog {
  readonly newInstallMajor: number;
  readonly majors: readonly PostgresSupportedMajor[];
  /** Adjacent major upgrades a release has proven and offers, e.g. 18 → 19. */
  readonly upgrades: ReadonlyArray<{ readonly from: number; readonly to: number }>;
}

export type PostgresTargets =
  /** The Server image makes no PostgreSQL claim at all. */
  | { readonly kind: 'absent' }
  /** It makes one that cannot be trusted; nothing may be swapped on its account. */
  | { readonly kind: 'invalid'; readonly value: string }
  /** A release from before the catalog: one pin, for whichever major it names. */
  | { readonly kind: 'single'; readonly image: string }
  | { readonly kind: 'catalog'; readonly catalog: PostgresSupportCatalog };

const IMAGE = /^postgres:[A-Za-z0-9_][A-Za-z0-9._-]{0,127}@sha256:[a-f0-9]{64}$/;
/** The catalog JSON may be 8 KiB; its base64 form is a third longer. */
const MAX_LABEL_CHARS = Math.ceil((8 * 1024) / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isMajor = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 999;

/**
 * Validate the catalog's shape, as `scripts/postgres-support.mjs check` does at release time.
 *
 * The release check also enforces policy (an `ending` major offers an upgrade, new
 * installs never start on one); here only what decides a swap is checked.
 *
 * Checked again here because the label is input like any other: it reaches the host
 * inside a signed image, but the decision it drives — which digest replaces a running
 * database — is made here, and a malformed catalog has to mean "touch nothing" rather
 * than a best-effort guess.
 */
export function parsePostgresSupport(value: string): PostgresSupportCatalog | undefined {
  // Base64 of the catalog JSON: build arguments and Dockerfile substitution both have
  // opinions about quotes and commas, and a label mangled on the way would stop all
  // maintenance on every host.
  if (value.length > MAX_LABEL_CHARS || !BASE64.test(value)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1) return undefined;
  if (!isMajor(parsed.newInstallMajor) || !Array.isArray(parsed.majors)) return undefined;
  const majors: PostgresSupportedMajor[] = [];
  for (const entry of parsed.majors) {
    if (!isRecord(entry) || !isMajor(entry.major)) return undefined;
    if (entry.support !== 'supported' && entry.support !== 'ending') return undefined;
    if (typeof entry.image !== 'string' || !IMAGE.test(entry.image)) return undefined;
    // The tag is only a claim, and the swap gate checks the binaries' own PG_MAJOR; but a
    // catalog whose tag contradicts its own key is wrong, and wrong input is refused whole.
    if (postgresMajorFromRef(entry.image) !== entry.major) return undefined;
    if (majors.some((existing) => existing.major === entry.major)) return undefined;
    majors.push({ major: entry.major, support: entry.support, image: entry.image });
  }
  if (!majors.some((entry) => entry.major === parsed.newInstallMajor)) return undefined;
  if (!Array.isArray(parsed.upgrades)) return undefined;
  const upgrades: Array<{ from: number; to: number }> = [];
  for (const path of parsed.upgrades) {
    if (!isRecord(path) || !isMajor(path.from) || !isMajor(path.to)) return undefined;
    if (path.to !== path.from + 1) return undefined;
    if (!majors.some((entry) => entry.major === path.from)) return undefined;
    if (!majors.some((entry) => entry.major === path.to)) return undefined;
    if (upgrades.some((existing) => existing.from === path.from)) return undefined;
    upgrades.push({ from: path.from, to: path.to });
  }
  return { newInstallMajor: parsed.newInstallMajor, majors, upgrades };
}

/**
 * Read what a Server image says about PostgreSQL.
 *
 * The catalog wins when it is present. An image that carries a catalog which does not
 * validate is `invalid`, not a fallback to the single pin: the single pin names the
 * new-install major, and falling back to it is exactly the behaviour that left 18 hosts
 * without updates.
 */
export async function readPostgresTargets(
  docker: Pick<DockerClient, 'inspectImageLabels'>,
  serverImage: string,
): Promise<PostgresTargets> {
  if (docker.inspectImageLabels === undefined) return { kind: 'absent' };
  const labels = await docker.inspectImageLabels(serverImage);
  const support = labels?.[POSTGRES_SUPPORT_LABEL]?.trim();
  if (support !== undefined && support !== '') {
    const catalog = parsePostgresSupport(support);
    return catalog === undefined
      ? { kind: 'invalid', value: support }
      : { kind: 'catalog', catalog };
  }
  // An empty label is what a PR or local build produces (the build arg defaults empty),
  // and it means the same thing as no label: this image makes no claim.
  const single = labels?.[POSTGRES_IMAGE_LABEL]?.trim();
  if (single === undefined || single === '') return { kind: 'absent' };
  if (!IMAGE.test(single)) return { kind: 'invalid', value: single };
  return { kind: 'single', image: single };
}

/**
 * The image that maintains `major`, or undefined when this release does not support it.
 *
 * A single-pin release maintains only the major its pin names. Answering with that pin
 * for any other major would offer a cross-major swap, which the gate refuses anyway, but
 * the honest answer is that there is no maintenance target.
 */
export function maintainedImage(targets: PostgresTargets, major: number): string | undefined {
  if (targets.kind === 'catalog')
    return targets.catalog.majors.find((entry) => entry.major === major)?.image;
  if (targets.kind === 'single' && postgresMajorFromRef(targets.image) === major)
    return targets.image;
  return undefined;
}

/** The image new installs start on: the one every release has always labelled. */
export function newInstallImage(targets: PostgresTargets): string | undefined {
  if (targets.kind === 'catalog')
    return targets.catalog.majors.find((entry) => entry.major === targets.catalog.newInstallMajor)
      ?.image;
  return targets.kind === 'single' ? targets.image : undefined;
}

/** The major a host on `major` can move to with this release, if any. */
export function upgradeFrom(targets: PostgresTargets, major: number): number | undefined {
  if (targets.kind !== 'catalog') return undefined;
  return targets.catalog.upgrades.find((path) => path.from === major)?.to;
}

/**
 * Whether this release keeps `major` maintained, and for how long it means to.
 *
 * `ending` is announced support: still maintained by this release, but the status tells
 * the operator to move, and a later release may drop the line. `unsupported` means this
 * release carries no maintenance target for it at all.
 */
export function supportOf(
  targets: PostgresTargets,
  major: number,
): PostgresSupportState | 'unsupported' | undefined {
  if (targets.kind === 'catalog')
    return targets.catalog.majors.find((entry) => entry.major === major)?.support ?? 'unsupported';
  if (targets.kind === 'single')
    return postgresMajorFromRef(targets.image) === major ? 'supported' : 'unsupported';
  return undefined;
}
