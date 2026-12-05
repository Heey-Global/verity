import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { POSTGRES_SUPPORT_LABEL } from '../packages/server/src/self-update/postgres-support.js';
import { offeredPostgresUpgrade } from '../packages/server/src/self-update/postgres-major-upgrade.js';
import { CATALOG_FILE, labelValue, parseCatalog, upgradeLines } from './postgres-support.mjs';

/**
 * A further major upgrade is one catalog entry, not a copy of the flow (ADR 0008 D14):
 * the release bakes the catalog into the image label, the Updater offers what the label
 * lists, and CI runs the same smoke for every listed path. A path that needed code of
 * its own would fail here at the first step that does not read the catalog.
 */
describe('a further PostgreSQL upgrade path', () => {
  const shipped = JSON.parse(readFileSync(CATALOG_FILE, 'utf8')) as {
    majors: Array<{ major: number; image: string; support: string }>;
    upgrades: Array<{ from: number; to: number }>;
  };
  const last = shipped.majors.reduce((top, entry) => (entry.major > top.major ? entry : top));
  const next = {
    major: last.major + 1,
    image: `postgres:${String(last.major + 1)}-alpine@sha256:${'f'.repeat(64)}`,
    support: 'supported',
  };
  // The shipped catalog plus the next major and a path onto it. The newest shipped major
  // is ending and new installs start on the next one, as the catalog requires.
  const extended = parseCatalog(
    JSON.stringify({
      ...shipped,
      newInstallMajor: next.major,
      majors: [
        ...shipped.majors.map((entry) =>
          entry.major === last.major ? { ...entry, support: 'ending' } : entry,
        ),
        next,
      ],
      upgrades: [...shipped.upgrades, { from: last.major, to: next.major }],
    }),
  );
  const docker = {
    inspectImageLabels: async () => ({ [POSTGRES_SUPPORT_LABEL]: labelValue(extended) }),
  };
  const server = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;

  it('is run by the CI upgrade smoke next to every shipped path', () => {
    // CI loops over this list with one script; a hard-coded pair there would leave
    // every further path untested however the list reads.
    const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
    };
    const smoke = workflow.jobs['server-image']?.steps?.find((step) =>
      step.run?.includes('.github/scripts/postgres-upgrade-smoke.mjs'),
    )?.run;
    expect(smoke).toContain('upgrades="$(node scripts/postgres-support.mjs upgrades)"');
    expect(smoke).toMatch(
      /while read -r from to; do[\s\S]*VERITY_CI_PG_FROM=\$from[\s\S]*done <<<"\$upgrades"/,
    );
    expect(upgradeLines(extended).trim().split('\n')).toEqual([
      ...upgradeLines(parseCatalog(readFileSync(CATALOG_FILE, 'utf8')))
        .trim()
        .split('\n')
        .filter(Boolean),
      `${last.image} ${next.image}`,
    ]);
  });

  it('is offered by the Updater from the image label alone, like every shipped path', async () => {
    for (const path of extended.upgrades) {
      const to = extended.majors.find((entry) => entry.major === path.to)!;
      expect(await offeredPostgresUpgrade(docker, server, path.from, path.to)).toEqual({
        image: to.image,
      });
    }
  });

  it('is not offered across two majors or from the new one', async () => {
    const none = (from: number, to: number) => ({
      refused: `this release offers no upgrade from PostgreSQL ${String(from)} to ${String(to)}`,
    });
    expect(await offeredPostgresUpgrade(docker, server, last.major - 1, next.major)).toEqual(
      none(last.major - 1, next.major),
    );
    expect(await offeredPostgresUpgrade(docker, server, next.major, next.major + 1)).toEqual(
      none(next.major, next.major + 1),
    );
  });
});
