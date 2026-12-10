import { randomUUID } from 'node:crypto';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { GitRunner } from './provisioner.js';
import { createProvisioner, fakeDocker } from './provisioner.test-helper.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
});

const OLD_HEAD = 'b'.repeat(40);

/** A project Verity moved from deleted repository 4242 to its successor 5555. */
async function replacedProject() {
  const id = randomUUID();
  await ctx.store.upsertProject({
    id,
    owner: 'example-org',
    repo: 'example-repo',
    containerName: `dev-${id}`,
    state: 'absent',
  });
  await ctx.db
    .updateTable('projects')
    .set({ github_repository_id: '4242' })
    .where('id', '=', id)
    .execute();
  await ctx.store.githubRepositories.replaceDeletedRepository({
    owner: 'example-org',
    repo: 'example-repo',
    previousId: '4242',
    id: '5555',
  });
  return id;
}

/** A clone that still holds the deleted repository's history, before an empty
 *  (or, with `remoteHeads`, a populated) new remote. */
function oldClone(remoteHeads = '', keptAlready?: string) {
  const calls: string[] = [];
  let headDeleted = false;
  const git: GitRunner = async (args) => {
    const joined = args.join(' ');
    calls.push(joined);
    const answer = (stdout = '') => Promise.resolve({ stdout, stderr: '' });
    if (joined.includes('ls-remote --heads')) return answer(remoteHeads);
    if (joined.includes('update-ref -d refs/heads/main')) headDeleted = true;
    if (joined.includes('symbolic-ref --short HEAD')) return answer('main\n');
    if (joined.includes('rev-parse --verify --quiet refs/verity/replaced/')) {
      if (keptAlready === undefined) throw new Error('no such ref');
      return answer(`${keptAlready}\n`);
    }
    if (/rev-parse --verify (--quiet )?HEAD/.test(joined)) {
      if (headDeleted) throw new Error('unborn HEAD');
      return answer(`${OLD_HEAD}\n`);
    }
    if (joined.includes('ls-tree')) return answer('');
    return answer();
  };
  const { client: docker } = fakeDocker();
  const provisioner = createProvisioner({
    store: ctx.store,
    db: ctx.db,
    docker,
    projectTokenMint: async () => 'tok',
    defaultImageRef: 'default',
    hostCloneRoot: '/srv/verity-dev/',
    git,
    isDirectory: (path) => !path.endsWith('/.devcontainer'),
  });
  (provisioner as unknown as { isRepoDir: () => boolean }).isRepoDir = () => true;
  const pushes = () => calls.filter((call) => / push /.test(` ${call} `));
  return { provisioner, calls, pushes };
}

describe('a clone that outlived its deleted GitHub repository', () => {
  // The silent failure guarded here: an empty successor is "bootstrapped" with
  // the clone's HEAD, i.e. the deleted repository's whole history, unasked.
  it('pushes nothing into an empty successor until someone decides', async () => {
    const id = await replacedProject();
    const { provisioner, pushes } = oldClone();

    await expect(provisioner.provision(id)).resolves.toMatchObject({ state: 'active' });

    expect(pushes()).toEqual([]);
    expect(await ctx.store.githubRepositories.checkoutReplacement(id)).toMatchObject({
      awaitingDecision: true,
      decision: null,
    });
  });

  it('uploads the previous history once the operator chose push', async () => {
    const id = await replacedProject();
    await ctx.store.githubRepositories.awaitCheckoutDecision(id);
    await ctx.store.githubRepositories.decideCheckoutReplacement(id, 'push');
    const { provisioner, calls, pushes } = oldClone();

    await provisioner.provision(id);

    expect(calls).toContain(
      `-C /srv/verity-dev/example-org-example-repo update-ref refs/heads/main ${OLD_HEAD}`,
    );
    expect(pushes()).toHaveLength(1);
    expect(await ctx.store.githubRepositories.checkoutReplacement(id)).toBeUndefined();
  });

  it('starts an empty successor from a fresh commit and keeps the old history locally', async () => {
    const id = await replacedProject();
    await ctx.store.githubRepositories.awaitCheckoutDecision(id);
    await ctx.store.githubRepositories.decideCheckoutReplacement(id, 'start_empty');
    const { provisioner, calls, pushes } = oldClone();

    await provisioner.provision(id);

    const clone = '-C /srv/verity-dev/example-org-example-repo';
    expect(calls).toContain(`${clone} update-ref refs/verity/replaced/4242/main ${OLD_HEAD} `);
    expect(calls).toContain(`${clone} read-tree --empty`);
    // The bootstrap commits an empty index instead of re-pointing main at the old HEAD.
    expect(calls).not.toContain(`${clone} update-ref refs/heads/main ${OLD_HEAD}`);
    expect(calls.some((call) => call.includes('commit --allow-empty'))).toBe(true);
    expect(pushes()).toHaveLength(1);
    expect(await ctx.store.githubRepositories.checkoutReplacement(id)).toBeUndefined();
  });

  // A failed bootstrap push leaves HEAD on the new initial commit; the retry must
  // not move the only ref that still reaches the deleted repository's history.
  it('never moves the kept history on a retry', async () => {
    const id = await replacedProject();
    await ctx.store.githubRepositories.awaitCheckoutDecision(id);
    await ctx.store.githubRepositories.decideCheckoutReplacement(id, 'start_empty');
    const kept = 'c'.repeat(40);
    const { provisioner, calls } = oldClone('', kept);

    await provisioner.provision(id);

    expect(calls.some((call) => call.includes('update-ref refs/verity/replaced/'))).toBe(false);
    expect(calls).toContain(
      `-C /srv/verity-dev/example-org-example-repo ls-tree -r -z --name-only ${kept}`,
    );
  });

  it('follows a successor that already has history without pushing', async () => {
    const id = await replacedProject();
    const { provisioner, calls, pushes } = oldClone(`${'a'.repeat(40)}\trefs/heads/main\n`);

    await provisioner.provision(id);

    expect(calls.some((call) => call.includes('fetch origin'))).toBe(true);
    const reset = calls.findIndex((call) => call.includes('reset --hard origin/'));
    const kept = calls.indexOf(
      `-C /srv/verity-dev/example-org-example-repo update-ref refs/verity/replaced/4242/main ${OLD_HEAD} `,
    );
    // The deleted repository's history stays reachable after the reset onto the successor.
    expect(kept).toBeGreaterThan(-1);
    expect(kept).toBeLessThan(reset);
    expect(pushes()).toEqual([]);
    expect(await ctx.store.githubRepositories.checkoutReplacement(id)).toBeUndefined();
  });
});
