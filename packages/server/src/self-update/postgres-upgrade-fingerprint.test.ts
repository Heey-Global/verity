import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POSTGRES_UPGRADE_FINGERPRINT } from './postgres-major-upgrade.js';

const adminUrl = process.env.VERITY_TEST_SHARED_POSTGRES_URL;

/**
 * The staging check's own query against a real PostgreSQL: two databases stand in for
 * the old cluster and its copy. A check that only compared counts and structure would
 * pass every copy below that differs in one value.
 */
describe.skipIf(!adminUrl)('PostgreSQL upgrade fingerprint', () => {
  const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
  const names: string[] = [];

  const urlOf = (name: string): string => {
    const url = new URL(adminUrl!);
    url.pathname = '/' + name;
    return url.toString();
  };
  /** A database with the same rows, inserted in the given order. */
  const database = async (order: readonly number[]): Promise<string> => {
    const name = 'verity_fingerprint_' + randomBytes(12).toString('hex');
    await admin.query(`CREATE DATABASE "${name}"`);
    names.push(name);
    const client = new pg.Client({ connectionString: urlOf(name) });
    await client.connect();
    try {
      await client.query(`create table items (
        id int primary key, label text, payload bytea, at timestamptz, ratio float8, span interval
      )`);
      for (const id of order)
        await client.query(
          `insert into items values ($1, $2, $3, '2026-01-02 03:04:05.678+02', $4, '1 day 02:03:04')`,
          [id, `item ${String(id)}`, Buffer.from([id, 0, 255]), id / 3],
        );
    } finally {
      await client.end();
    }
    return name;
  };
  const fingerprint = async (name: string, timeZone: string): Promise<string> => {
    // A server whose own defaults differ must not change the result: the check pins them.
    const client = new pg.Client({
      connectionString: urlOf(name),
      options: `-c TimeZone=${timeZone} -c DateStyle=SQL,DMY -c extra_float_digits=0`,
    });
    await client.connect();
    try {
      for (const option of POSTGRES_UPGRADE_FINGERPRINT.options.matchAll(/-c (\w+)=(\S+)/g))
        await client.query(`select set_config($1, $2, false)`, [option[1], option[2]]);
      const result = await client.query<{ line: string }>(
        `select line from (${POSTGRES_UPGRADE_FINGERPRINT.query}) as fingerprint(line)`,
      );
      return result.rows[0]!.line;
    } finally {
      await client.end();
    }
  };

  let original: string;
  let copy: string;
  beforeAll(async () => {
    original = await database([1, 2, 3, 4]);
    copy = await database([4, 2, 3, 1]);
  });
  afterAll(async () => {
    for (const name of names) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
  });

  it('matches a copy whose rows arrived in another order and session settings', async () => {
    expect(await fingerprint(copy, 'America/Los_Angeles')).toBe(
      await fingerprint(original, 'Asia/Tokyo'),
    );
  });

  it('detects one changed value with the row count unchanged', async () => {
    const before = await fingerprint(original, 'UTC');
    const client = new pg.Client({ connectionString: urlOf(copy) });
    await client.connect();
    try {
      await client.query(`update items set label = 'item 3 changed' where id = 3`);
      expect(await fingerprint(copy, 'UTC')).not.toBe(before);
      await client.query(`update items set label = 'item 3' where id = 3`);
      expect(await fingerprint(copy, 'UTC')).toBe(before);
    } finally {
      await client.end();
    }
  });
});
