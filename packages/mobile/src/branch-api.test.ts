import { expect, it } from 'vitest';
import { branchListSchema } from './branch-api.js';

it('keeps same-number PRs from separate repositories and accepts legacy branch responses', () => {
  const pull = {
    number: 7,
    title: 'Update API',
    url: 'https://github.com/team/api/pull/7',
    phase: 'open',
    pipeline: 'running',
    mergeable: null,
    checks: { completed: 1, total: 3, failed: 0, successful: 1, pending: 2 },
  };
  const legacy = { current: 'feat/api', switchable: [], pullRequest: pull };
  const repository = { name: 'api', owner: 'team', repo: 'api', id: 'default:p', isDefault: true };
  const rows = [
    { ...pull, repository },
    {
      ...pull,
      url: 'https://forge.test/team/app/pulls/7',
      repository: {
        ...repository,
        id: 'app',
        name: 'app',
        repo: 'app',
        isDefault: false,
        codeHost: { provider: 'forgejo', baseUrl: 'https://forge.test' },
      },
    },
  ];
  expect(branchListSchema.parse(legacy).pullRequests).toBeUndefined();
  expect(branchListSchema.parse({ ...legacy, pullRequests: rows }).pullRequests).toEqual(rows);
});

it("tells an older server's missing issue apart from none, and drops a malformed one", () => {
  const base = { current: 'fix/123-login', switchable: [] };
  // Absent: the app reads the branch itself; null: the session is linked to no issue.
  expect(branchListSchema.parse(base).issue).toBeUndefined();
  expect(branchListSchema.parse({ ...base, issue: null }).issue).toBeNull();
  expect(
    branchListSchema.parse({
      ...base,
      issue: { number: 128, source: 'chosen', owner: 'a', repo: 'b' },
    }).issue,
  ).toMatchObject({ number: 128, source: 'chosen' });
  // A field this client cannot read must not fail the whole branch list.
  expect(branchListSchema.parse({ ...base, issue: { number: 'x' } }).issue).toBeUndefined();
  // An unknown source from a newer server still shows the number, also when the
  // branch names another one: only a `branch` source follows the branch.
  expect(branchListSchema.parse({ ...base, issue: { number: 7, source: 'later' } }).issue).toEqual({
    number: 7,
    source: 'chosen',
  });
});
