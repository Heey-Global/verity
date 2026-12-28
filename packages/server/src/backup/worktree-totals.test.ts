import { expect, it } from 'vitest';
import { WorktreeTotals } from './worktree-totals.js';

it('classifies regular file bytes without counting tracked files as ignored', () => {
  const totals = new WorktreeTotals();
  totals.register('workspaces/a', 'key');
  totals.file('workspaces/a/.env', 3, 'file', false);
  totals.file('workspaces/a/keep', 7, 'file', false);
  totals.file('workspaces/a/token', 9, 'file', false);
  totals.file('workspaces/a/sub/keep', 11, 'file', false);
  totals.file('sessions/x/other', 13, 'file', false);
  totals.file('workspaces/a/changed', 23, 'file', true);
  totals.file('workspaces/a/rebuilt', 29, 'blob', true);
  totals.rule('git/key/git/info/exclude')!(Buffer.from('# local\n/token\n'));
  totals.rule('workspaces/a/.gitignore')!(Buffer.from('.env\r\nchanged\nrebuilt\n'));
  expect(totals.read()).toEqual({
    referencedBytes: '29',
    changedBytes: '23',
    ignoredBytes: '12',
    untrackedBytes: '7',
    unknownBytes: '24',
  });
});
it.each(['!secret', 'dir/file', '*', 'x'.repeat(8193), undefined])(
  'leaves uncertain rules unknown',
  (value) => {
    const totals = new WorktreeTotals();
    totals.register('sessions/a', 'k');
    totals.file('sessions/a/secret', 17, 'file', false);
    totals.rule('sessions/a/.gitignore')!(value === undefined ? undefined : Buffer.from(value));
    expect(totals.read()).toMatchObject({
      unknownBytes: '17',
      untrackedBytes: '0',
      ignoredBytes: '0',
    });
  },
);
it('keeps bytes beyond the diagnostic budget in the unknown total', () => {
  const totals = new WorktreeTotals();
  totals.register('sessions/a', 'k');
  for (let i = 0; i < 10000; i++) totals.file('sessions/a/' + String(i), 1, 'file', false);
  const values = totals.read();
  expect(Number(values.unknownBytes)).toBeGreaterThan(0);
  expect(Number(values.unknownBytes) + Number(values.untrackedBytes)).toBe(10000);
});
