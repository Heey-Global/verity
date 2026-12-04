import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { POSTGRES_IMAGE_LABEL } from './postgres-image-ref.js';
import {
  maintainedImage,
  newInstallImage,
  parsePostgresSupport,
  POSTGRES_SUPPORT_LABEL,
  readPostgresTargets,
  supportOf,
  upgradeFrom,
} from './postgres-support.js';

const EIGHTEEN = `postgres:18-alpine@sha256:${'a'.repeat(64)}`;
const NINETEEN = `postgres:19-alpine@sha256:${'b'.repeat(64)}`;
const encode = (json: string) => Buffer.from(json).toString('base64');
const catalog = (overrides: Record<string, unknown> = {}) =>
  encode(
    JSON.stringify({
      schemaVersion: 1,
      newInstallMajor: 19,
      majors: [
        { major: 18, support: 'supported', image: EIGHTEEN },
        { major: 19, support: 'supported', image: NINETEEN },
      ],
      upgrades: [{ from: 18, to: 19 }],
      ...overrides,
    }),
  );

describe('the PostgreSQL support catalog label', () => {
  it('accepts the catalog the release workflow bakes from deploy/postgres/support.json', () => {
    // Read from the file itself, so a catalog edit the Updater would reject fails
    // here rather than on a host, where it would silently stop all maintenance.
    const file = readFileSync(new URL('../../../../deploy/postgres/support.json', import.meta.url));
    const parsed = parsePostgresSupport(encode(JSON.stringify(JSON.parse(file.toString('utf8')))));
    expect(parsed).toBeDefined();
    expect(parsed!.majors.map((entry) => entry.major)).toContain(parsed!.newInstallMajor);
  });

  it('reads one maintained image per major', () => {
    const parsed = parsePostgresSupport(catalog());
    expect(parsed).toEqual({
      newInstallMajor: 19,
      majors: [
        { major: 18, support: 'supported', image: EIGHTEEN },
        { major: 19, support: 'supported', image: NINETEEN },
      ],
      upgrades: [{ from: 18, to: 19 }],
    });
  });

  it.each([
    ['not JSON', encode('{')],
    [
      'unencoded JSON, as a mangled build argument would leave it',
      JSON.stringify({ schemaVersion: 1 }),
    ],
    ['another schema', catalog({ schemaVersion: 2 })],
    ['a new-install major it does not list', catalog({ newInstallMajor: 20 })],
    ['a skipped major', catalog({ upgrades: [{ from: 18, to: 20 }] })],
    ['a downgrade', catalog({ upgrades: [{ from: 19, to: 18 }] })],
    [
      'an unknown support state',
      catalog({ majors: [{ major: 19, support: 'lts', image: NINETEEN }] }),
    ],
    [
      'a tag that names another major',
      catalog({ majors: [{ major: 18, support: 'supported', image: NINETEEN }] }),
    ],
    [
      'an unpinned image',
      catalog({ majors: [{ major: 19, support: 'supported', image: 'postgres:19-alpine' }] }),
    ],
    [
      'another registry',
      catalog({
        majors: [
          { major: 19, support: 'supported', image: `evil/postgres:19@sha256:${'c'.repeat(64)}` },
        ],
      }),
    ],
    [
      'a duplicated major',
      catalog({
        majors: [
          { major: 19, support: 'supported', image: NINETEEN },
          { major: 19, support: 'supported', image: NINETEEN },
        ],
        upgrades: [],
      }),
    ],
    ['an oversized label', catalog({ padding: 'x'.repeat(9000) })],
  ])('refuses %s', (_name, value) => {
    expect(parsePostgresSupport(value)).toBeUndefined();
  });
});

describe('reading a release’s PostgreSQL targets', () => {
  const read = (labels: Record<string, string> | undefined) =>
    readPostgresTargets({ inspectImageLabels: async () => labels }, 'server');

  it('prefers the catalog and answers per running major', async () => {
    const targets = await read({
      [POSTGRES_IMAGE_LABEL]: NINETEEN,
      [POSTGRES_SUPPORT_LABEL]: catalog(),
    });
    expect(targets.kind).toBe('catalog');
    expect(maintainedImage(targets, 18)).toBe(EIGHTEEN);
    expect(maintainedImage(targets, 19)).toBe(NINETEEN);
    expect(maintainedImage(targets, 17)).toBeUndefined();
    expect(newInstallImage(targets)).toBe(NINETEEN);
    expect(upgradeFrom(targets, 18)).toBe(19);
    expect(upgradeFrom(targets, 19)).toBeUndefined();
    expect(supportOf(targets, 17)).toBe('unsupported');
  });

  it('marks an invalid catalog invalid instead of falling back to the single pin', async () => {
    await expect(
      read({
        [POSTGRES_IMAGE_LABEL]: NINETEEN,
        [POSTGRES_SUPPORT_LABEL]: encode('{"schemaVersion":1}'),
      }),
    ).resolves.toEqual({ kind: 'invalid', value: encode('{"schemaVersion":1}') });
  });

  it('keeps a pre-catalog release to the one major its single pin names', async () => {
    const targets = await read({ [POSTGRES_IMAGE_LABEL]: NINETEEN });
    expect(targets).toEqual({ kind: 'single', image: NINETEEN });
    expect(maintainedImage(targets, 19)).toBe(NINETEEN);
    expect(maintainedImage(targets, 18)).toBeUndefined();
    expect(supportOf(targets, 18)).toBe('unsupported');
  });

  it('treats empty labels, as PR builds bake them, as no claim', async () => {
    await expect(
      read({ [POSTGRES_IMAGE_LABEL]: '', [POSTGRES_SUPPORT_LABEL]: ' ' }),
    ).resolves.toEqual({
      kind: 'absent',
    });
    await expect(read(undefined)).resolves.toEqual({ kind: 'absent' });
  });
});
