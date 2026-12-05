#!/usr/bin/env node
// The PostgreSQL majors a Verity release maintains, and the one a new install starts on.
//
//   node scripts/postgres-support.mjs check      validate the catalog against deploy/docker-compose.yml
//   node scripts/postgres-support.mjs label      print the catalog as the Server image label value
//   node scripts/postgres-support.mjs verify-label <value>   compare a built image's label
//   node scripts/postgres-support.mjs images     print every supported image, one per line
//   node scripts/postgres-support.mjs registry   check every pin against Docker Hub
//
// deploy/postgres/support.json is the single source of truth (ADR 0008 D14). Every
// supported major keeps its own digest pin, so a host that runs PostgreSQL 18 keeps
// receiving 18.x fixes after new installs have moved to 19. The compose file's pin is
// what a fresh install bootstraps from; it has to be the catalog's new-install image, and
// `check` refuses a tree where the two disagree, so a Renovate major bump of the compose
// file cannot silently change what new installs run without a reviewed catalog change.
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CATALOG_FILE = 'deploy/postgres/support.json';
export const COMPOSE_FILE = 'deploy/docker-compose.yml';

/** The shape parsePostgresSupport in packages/server/src/self-update/postgres-support.ts
 *  accepts, with the major the tag must name captured. */
const IMAGE = /^postgres:([1-9][0-9]{0,2})(?:[.-][A-Za-z0-9._-]*)?@sha256:[a-f0-9]{64}$/u;
const SUPPORT = new Set(['supported', 'ending']);
const PLATFORMS = ['amd64', 'arm64'];
/** Mirrors MAX_LABEL_BYTES in packages/server/src/self-update/postgres-support.ts. */
const MAX_LABEL_BYTES = 8 * 1024;

/**
 * @typedef {{ major: number, support: 'supported' | 'ending', image: string }} Major
 * @typedef {{ schemaVersion: 1, newInstallMajor: number, majors: Major[], upgrades: Array<{ from: number, to: number }> }} Catalog
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {unknown} value @returns {unknown[]} */
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * Parse and validate the catalog. Throws with every problem found, not just the first.
 * @param {string} text
 * @returns {Catalog}
 */
export function parseCatalog(text) {
  /** @type {unknown} */
  const parsed = JSON.parse(text);
  const value = isRecord(parsed) ? parsed : {};
  /** @type {string[]} */
  const problems = [];
  if (value.schemaVersion !== 1) problems.push('schemaVersion must be 1');
  /** @type {Major[]} */
  const majors = [];
  for (const entry of list(value.majors)) {
    const record = isRecord(entry) ? entry : {};
    const major = record.major;
    // The same bounds the Updater applies (postgres-support.ts); a catalog this accepts
    // and the host rejects would stop all PostgreSQL maintenance.
    if (typeof major !== 'number' || !Number.isInteger(major) || major < 10 || major > 999) {
      problems.push(`major ${JSON.stringify(major)} is not a PostgreSQL major`);
      continue;
    }
    if (majors.some((existing) => existing.major === major))
      problems.push(`major ${major} is listed twice`);
    if (majors.length > 0 && majors[majors.length - 1].major >= major)
      problems.push('majors must be listed in ascending order');
    const support = record.support;
    if (support !== 'supported' && support !== 'ending')
      problems.push(`major ${major}: support must be one of ${[...SUPPORT].join(', ')}`);
    const image = typeof record.image === 'string' ? record.image : '';
    const match = IMAGE.exec(image);
    if (match === null)
      problems.push(`major ${major}: image must be an official digest-pinned postgres reference`);
    else if (Number(match[1]) !== major)
      problems.push(`major ${major}: image tag names major ${match[1]}`);
    majors.push({ major, support: support === 'ending' ? 'ending' : 'supported', image });
  }
  if (majors.length === 0) problems.push('majors must list at least one supported major');
  const known = (/** @type {unknown} */ major) => majors.find((entry) => entry.major === major);
  const newInstallMajor = value.newInstallMajor;
  const newInstall = known(newInstallMajor);
  if (newInstall === undefined)
    problems.push(`newInstallMajor ${JSON.stringify(newInstallMajor)} is not supported`);
  else if (newInstall.support !== 'supported')
    problems.push('newInstallMajor must not be a major whose support is ending');
  /** @type {Array<{ from: number, to: number }>} */
  const upgrades = [];
  for (const path of list(value.upgrades)) {
    const record = isRecord(path) ? path : {};
    const from = known(record.from);
    const to = known(record.to);
    if (from === undefined || to === undefined)
      problems.push(`upgrade ${JSON.stringify(path)} names an unsupported major`);
    // One major at a time: every path is proven by the Docker matrix on its own, and a
    // skipped major is a path nobody tested.
    else if (to.major !== from.major + 1)
      problems.push(`upgrade ${from.major} -> ${to.major} must go to the next major`);
    else if (upgrades.some((existing) => existing.from === from.major))
      problems.push(`upgrade ${from.major} -> ${to.major} is listed twice`);
    else upgrades.push({ from: from.major, to: to.major });
  }
  // A major whose support is ending has to offer the way off it, or the status would
  // tell an operator to move without any move to make.
  for (const entry of majors)
    if (entry.support === 'ending' && !upgrades.some((path) => path.from === entry.major))
      problems.push(`major ${entry.major} is ending but has no upgrade path`);
  const catalog = { schemaVersion: 1, newInstallMajor: newInstall?.major ?? 0, majors, upgrades };
  if (Buffer.byteLength(JSON.stringify(catalog)) > MAX_LABEL_BYTES)
    problems.push(`the label would exceed ${MAX_LABEL_BYTES} bytes, which the Updater refuses`);
  if (problems.length > 0 || newInstall === undefined)
    throw new Error(`${CATALOG_FILE}:\n  ${problems.join('\n  ')}`);
  return /** @type {Catalog} */ (catalog);
}

/** @param {Catalog} catalog */
export function newInstallImage(catalog) {
  return catalog.majors.find((entry) => entry.major === catalog.newInstallMajor).image;
}

/**
 * The digest-pinned postgres images in the compose file. Exactly one is expected.
 * @param {string} compose
 */
export function composePins(compose) {
  return [
    ...compose.matchAll(/^[ \t]*image:[ \t]*(postgres:[^\s]+@sha256:[0-9a-f]{64})[ \t]*$/gmu),
  ].map((match) => match[1]);
}

/** @param {Catalog} catalog @param {string} compose */
export function checkCompose(catalog, compose) {
  const pins = composePins(compose);
  if (pins.length !== 1)
    throw new Error(
      `expected exactly one digest-pinned postgres image in ${COMPOSE_FILE}, found ${pins.length}`,
    );
  if (pins[0] !== newInstallImage(catalog))
    throw new Error(
      `${COMPOSE_FILE} installs ${pins[0]} but ${CATALOG_FILE} names ${newInstallImage(catalog)} ` +
        'for new installs. Change both together: a new major needs its own catalog entry first.',
    );
}

/**
 * The label value the Server image carries: the catalog itself, compact and base64
 * encoded, because build arguments and Dockerfile substitution both treat quotes and
 * commas specially. The Updater validates it again on the host.
 * @param {Catalog} catalog
 */
export function labelValue(catalog) {
  return Buffer.from(labelJson(catalog)).toString('base64');
}

/**
 * One `<from image> <to image>` line per offered upgrade: what the CI upgrade smoke
 * runs, once per line, with the same script for every path.
 * @param {Catalog} catalog
 */
export function upgradeLines(catalog) {
  const image = (major) => catalog.majors.find((entry) => entry.major === major)?.image;
  return catalog.upgrades.map((path) => `${image(path.from)} ${image(path.to)}\n`).join('');
}

/** @param {Catalog} catalog */
function labelJson(catalog) {
  return JSON.stringify({
    schemaVersion: catalog.schemaVersion,
    newInstallMajor: catalog.newInstallMajor,
    majors: catalog.majors.map(({ major, support, image }) => ({ major, support, image })),
    upgrades: catalog.upgrades.map(({ from, to }) => ({ from, to })),
  });
}

const REGISTRY = 'https://registry-1.docker.io/v2/library/postgres';
const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(',');

/**
 * Check one pin against Docker Hub: the digest exists, it is an index that carries
 * every platform Verity hosts run, and the binaries it ships are the major it claims.
 * @param {Major} entry @param {typeof fetch} [get]
 * @returns {Promise<string>} the PostgreSQL version the pin ships
 */
export async function checkRegistry(entry, get = fetch) {
  const digest = entry.image.slice(entry.image.indexOf('@') + 1);
  /** @param {string} url @param {RequestInit} [init] @returns {Promise<Record<string, unknown>>} */
  const json = async (url, init) => {
    // A stalled registry fails the release step instead of holding it until timeout.
    const response = await get(url, { ...init, signal: globalThis.AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${entry.image}: ${url} answered ${response.status}`);
    /** @type {unknown} */
    const body = await response.json();
    return isRecord(body) ? body : {};
  };
  const auth = await json(
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository:library/postgres:pull',
  );
  const headers = { Authorization: `Bearer ${String(auth.token)}`, Accept: ACCEPT };
  /** @param {string} path */
  const read = (path) => json(`${REGISTRY}/${path}`, { headers });
  const index = await read(`manifests/${digest}`);
  /** @param {string} architecture @returns {string | undefined} */
  const linux = (architecture) => {
    for (const item of list(index.manifests)) {
      const record = isRecord(item) ? item : {};
      const platform = isRecord(record.platform) ? record.platform : {};
      if (platform.os === 'linux' && platform.architecture === architecture)
        return typeof record.digest === 'string' ? record.digest : undefined;
    }
    return undefined;
  };
  const missing = PLATFORMS.filter((architecture) => linux(architecture) === undefined);
  if (missing.length > 0)
    throw new Error(`${entry.image} is not published for linux/${missing.join(', linux/')}`);
  /** @type {Set<string | undefined>} */
  const versions = new Set();
  for (const architecture of PLATFORMS) {
    const manifest = await read(`manifests/${String(linux(architecture))}`);
    const configRef = isRecord(manifest.config) ? manifest.config.digest : undefined;
    const blob = await read(`blobs/${String(configRef)}`);
    const config = isRecord(blob.config) ? blob.config : {};
    const env = list(config.Env).filter((item) => typeof item === 'string');
    /** @param {string} name */
    const value = (name) => env.find((item) => item.startsWith(`${name}=`))?.slice(name.length + 1);
    const major = value('PG_MAJOR');
    if (major !== String(entry.major))
      throw new Error(
        `${entry.image} (${architecture}) ships PG_MAJOR=${String(major)}, not ${entry.major}`,
      );
    versions.add(value('PG_VERSION'));
  }
  // One pin is one release; architectures that disagree are not the same PostgreSQL.
  if (versions.size !== 1)
    throw new Error(`${entry.image} ships different PG_VERSION per architecture`);
  return [...versions][0] ?? 'unknown';
}

/** @param {string[]} argv */
async function main(argv) {
  const catalog = parseCatalog(readFileSync(CATALOG_FILE, 'utf8'));
  switch (argv[0]) {
    case 'check':
      checkCompose(catalog, readFileSync(COMPOSE_FILE, 'utf8'));
      console.log(
        `PostgreSQL ${catalog.majors.map((entry) => entry.major).join(', ')} supported; ` +
          `new installs start on ${catalog.newInstallMajor}`,
      );
      return;
    case 'label':
      checkCompose(catalog, readFileSync(COMPOSE_FILE, 'utf8'));
      process.stdout.write(`${labelValue(catalog)}\n`);
      return;
    case 'verify-label':
      // The label as the built image carries it, compared with what this tree bakes.
      if (argv[1] !== labelValue(catalog))
        throw new Error('the image label org.verity.postgres-support does not match the catalog');
      console.log('org.verity.postgres-support matches deploy/postgres/support.json');
      return;
    case 'images':
      process.stdout.write(catalog.majors.map((entry) => `${entry.image}\n`).join(''));
      return;
    case 'upgrades':
      process.stdout.write(upgradeLines(catalog));
      return;
    case 'registry':
      for (const entry of catalog.majors)
        console.log(`${entry.image}: PostgreSQL ${await checkRegistry(entry)}`);
      return;
    default:
      throw new Error(
        'usage: postgres-support.mjs check|label|verify-label <value>|images|upgrades|registry',
      );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
