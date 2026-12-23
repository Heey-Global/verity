import { createHash } from 'node:crypto';

import { canonicalJson } from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';
import { brokeredGrantTarget } from './brokered-grants.js';

describe('CLI invocation grants', () => {
  const input = {
    command: ['/usr/local/bin/kubectl', 'get', 'pods'],
    secrets: [{ secretAlias: 'TOKEN', env: 'TOKEN' }],
  };
  it('binds reusable consent to command, secrets and execution context', () => {
    const target = brokeredGrantTarget('verity_secret_run', input);
    expect(target?.target).toMatch(/^v2:\/usr\/local\/bin\/kubectl#[a-f0-9]{64}$/u);
    for (const change of [
      { command: [...input.command, '--all-namespaces'] },
      { secrets: [{ secretAlias: 'OTHER', env: 'TOKEN' }] },
      { secrets: [{ secretAlias: 'TOKEN', env: 'TOKEN_FILE', injection: 'file' }] },
      { cwd: '/work/other' },
    ]) {
      expect(brokeredGrantTarget('verity_secret_run', { ...input, ...change })?.target).not.toBe(
        target?.target,
      );
    }
  });
  it('binds the same consent whether or not the card fields are present', () => {
    // A card answered later carries the stored request; the next call carries the
    // fields the Server adds to show it. Both must name the same grant.
    const run = { ...input, cwd: '/work/s1' };
    const shown = {
      ...run,
      secretDelivery: [{ reference: 'TOKEN', delivery: 'plaintext' }],
      secretApproval: { projectId: 'p1', secrets: [] },
      knowledgeFrom: ['p2'],
    };
    expect(brokeredGrantTarget('verity_secret_run', shown)?.target).toBe(
      brokeredGrantTarget('verity_secret_run', run)?.target,
    );
    // Grants recorded from a stored request keep their target.
    const expected = createHash('sha256')
      .update(
        canonicalJson({
          ...run,
          secrets: input.secrets.map((secret) => ({ ...secret, injection: 'env' })),
        }),
      )
      .digest('hex');
    expect(brokeredGrantTarget('verity_secret_run', run)?.target).toBe(
      `v2:/usr/local/bin/kubectl#${expected}`,
    );
  });
  it('supports inline code and dynamic entry scripts', () => {
    expect(
      brokeredGrantTarget('verity_secret_run', {
        ...input,
        command: ['/bin/sh', '-c', 'deploy'],
      }),
    ).toBeDefined();
    expect(
      brokeredGrantTarget('verity_secret_run', {
        ...input,
        entryScript: { loading: 'dynamic' },
      }),
    ).toBeDefined();
  });
  describe('isolated entry scripts', () => {
    const sha256 = 'a'.repeat(64);
    const scripted = (command: string[], path = '/work/s1/scripts/check.py') => ({
      secrets: input.secrets,
      command,
      entryScript: { path, projectPath: 'scripts/check.py', sha256, loading: 'isolated' },
    });
    it('keeps the target of a grant recorded without interpreter options', () => {
      // A changed descriptor would silently orphan every grant already stored.
      const expected = createHash('sha256')
        .update(
          canonicalJson({
            command: ['/usr/bin/python3', 'scripts/check.py', '--verbose'],
            secrets: input.secrets.map((secret) => ({ ...secret, injection: 'env' })),
            entryScript: { projectPath: 'scripts/check.py', sha256, loading: 'isolated' },
          }),
        )
        .digest('hex');
      expect(
        brokeredGrantTarget(
          'verity_secret_run',
          scripted(['/usr/bin/python3', '/work/s1/scripts/check.py', '--verbose']),
        )?.target,
      ).toBe(`v1:/usr/bin/python3#${expected}`);
    });
    it('accepts Python isolation options before the script and binds them', () => {
      const plain = brokeredGrantTarget(
        'verity_secret_run',
        scripted(['/usr/bin/python3', '/work/s1/scripts/check.py']),
      );
      const isolated = brokeredGrantTarget(
        'verity_secret_run',
        scripted(['/usr/bin/python3.15', '-I', '-u', '/work/s1/scripts/check.py']),
      );
      expect(isolated).toBeDefined();
      expect(isolated?.target).not.toBe(plain?.target);
      // The same flags from another session's worktree reuse the grant.
      expect(
        brokeredGrantTarget(
          'verity_secret_run',
          scripted(
            ['/usr/bin/python3.15', '-I', '-u', '/work/s2/scripts/check.py'],
            '/work/s2/scripts/check.py',
          ),
        )?.target,
      ).toBe(isolated?.target);
    });
    it('refuses options that are not isolation-only or interpreters other than Python', () => {
      for (const command of [
        ['/usr/bin/python3', '-m', '/work/s1/scripts/check.py'],
        ['/usr/bin/python3', '-X', 'importtime', '/work/s1/scripts/check.py'],
        ['/usr/bin/node', '-I', '/work/s1/scripts/check.py'],
      ]) {
        expect(brokeredGrantTarget('verity_secret_run', scripted(command))).toBeUndefined();
      }
    });
  });
  it('rejects malformed invocation scopes', () => {
    expect(brokeredGrantTarget('verity_secret_run', { ...input, command: [] })).toBeUndefined();
    expect(brokeredGrantTarget('verity_secret_run', { ...input, secrets: [] })).toBeUndefined();
  });
});
