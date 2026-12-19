import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

type Step = {
  id?: string;
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
};
type Job = {
  permissions: Record<string, string>;
  env: Record<string, string>;
  steps: Step[];
  strategy?: { matrix: { include: { component: string; image: string }[] } };
};
const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
  jobs: Record<string, Job>;
};
const digest = `sha256:${'a'.repeat(64)}`;

// Every container image the release publishes, by job and (for matrix jobs) component.
const signedPublications: { jobName: string; component?: string }[] = [
  { jobName: 'publish-sandbox' },
  { jobName: 'publish-toolkit' },
  { jobName: 'publish-project-relay' },
  { jobName: 'publish-preview-images', component: 'edge' },
  { jobName: 'publish-preview-images', component: 'connector' },
  { jobName: 'publish-matrix-connector' },
];

for (const { jobName, component } of signedPublications) {
  describe(`${jobName}${component ? ` (${component})` : ''} signatures`, () => {
    const job = workflow.jobs[jobName]!;
    const signing = job.steps.find((step) => step.name === 'Sign and verify published artifacts')!;
    const installer = job.steps.find((step) => step.name === 'Install release signature verifier')!;
    const publication = job.steps.find((step) => step.name?.startsWith('Publish ') && step.run)!;
    const entry = job.strategy?.matrix.include.find((include) => include.component === component);
    const repositories = entry
      ? [`${job.env.REGISTRY}/${entry.image}`]
      : job.env.IMAGE_NAME
        ? [job.env.IMAGE_NAME, job.env.IMAGE_NAME_NEW]
            .filter((name): name is string => Boolean(name))
            .map((name) => `${job.env.REGISTRY}/${name}`)
        : [publication.run!.match(/image=(ghcr\.io\/\S+)/)![1]!];

    function run(overrides: Record<string, string> = {}) {
      const root = mkdtempSync(join(tmpdir(), 'verity-release-signatures-'));
      const log = join(root, 'calls');
      try {
        writeFileSync(join(root, 'docker'), '#!/bin/sh\nprintf "%s\\n" "${MOCK_DIGEST}"\n');
        writeFileSync(
          join(root, 'cosign'),
          '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MOCK_LOG"\ncase "$1" in sign) exit "${MOCK_SIGN_STATUS:-0}";; verify) exit "${MOCK_VERIFY_STATUS:-0}";; *) exit 99;; esac\n',
        );
        chmodSync(join(root, 'docker'), 0o755);
        chmodSync(join(root, 'cosign'), 0o755);
        writeFileSync(log, '');
        const result = spawnSync('bash', ['-c', signing.run!], {
          encoding: 'utf8',
          env: {
            ...process.env,
            ...job.env,
            VERSION: '1.2.3',
            GITHUB_OUTPUT: join(root, 'github-output'),
            PATH: `${root}:${process.env.PATH ?? ''}`,
            MOCK_LOG: log,
            MOCK_DIGEST: digest,
            ...(entry && {
              IMAGE_NAME: entry.image,
              DIGEST: overrides.MOCK_DIGEST ?? digest,
            }),
            ...(jobName === 'publish-matrix-connector' && {
              REFERENCE: `${repositories[0]}@${overrides.MOCK_DIGEST ?? digest}`,
            }),
            ...overrides,
          },
        });
        return { status: result.status, stderr: result.stderr, calls: readFileSync(log, 'utf8') };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    it('requires keyless credentials and signs each published repository by digest', () => {
      expect(job.permissions['id-token']).toBe('write');
      expect(installer.uses).toMatch(/^sigstore\/cosign-installer@[a-f0-9]{40}$/);
      expect(job.steps.indexOf(installer)).toBeLessThan(job.steps.indexOf(signing));
      expect(job.steps.indexOf(signing)).toBeGreaterThan(job.steps.indexOf(publication));
      const result = run();
      expect(result.status, result.stderr).toBe(0);
      const calls = result.calls.trim().split('\n');
      expect(calls).toHaveLength(repositories.length * 2);
      const security = readFileSync('SECURITY.md', 'utf8');
      const issuer = security.match(/--certificate-oidc-issuer (\S+)/)![1]!;
      const identity = security.match(/--certificate-identity (\S+)/)![1]!;
      for (const [index, repository] of repositories.entries()) {
        expect(calls[index * 2]).toBe(`sign --yes ${repository}@${digest}`);
        expect(calls[index * 2 + 1]).toBe(
          `verify --certificate-oidc-issuer ${issuer} --certificate-identity ${identity} ${repository}@${digest}`,
        );
      }
    });

    if (jobName === 'publish-preview-images') {
      it('verifies the published index before uploading its reference', () => {
        expect(entry).toBeDefined();
        expect(signing.if).toBeUndefined();
        expect(installer.if).toBeUndefined();
        expect(signing.env).toEqual({
          IMAGE_NAME: '${{ matrix.image }}',
          DIGEST: '${{ steps.publish.outputs.digest }}',
        });
        expect(publication.id).toBe('publish');
        expect(publication.run).toContain('echo "digest=$digest" >> "$GITHUB_OUTPUT"');
        const record = job.steps.find((step) => step.name === 'Record immutable image reference')!;
        expect(record.env?.DIGEST).toBe(signing.env?.DIGEST);
        expect(record.run).toContain('reference="${REGISTRY}/${{ matrix.image }}@${DIGEST}"');

        const upload = job.steps.find((step) => step.name === 'Upload immutable image reference')!;
        expect(job.steps.indexOf(record)).toBeGreaterThan(job.steps.indexOf(signing));
        expect(job.steps.indexOf(upload)).toBeGreaterThan(job.steps.indexOf(record));
      });
    }

    if (jobName === 'publish-matrix-connector') {
      it('signs exactly the digest the Server bundles, after it is recorded', () => {
        const record = job.steps.find((step) => step.id === 'connector-reference')!;
        expect(signing.env).toEqual({
          REFERENCE: '${{ steps.connector-reference.outputs.image }}',
        });
        expect(job.steps.indexOf(signing)).toBeGreaterThan(job.steps.indexOf(record));
      });

      it('rejects a reference from another repository', () => {
        const result = run({ REFERENCE: `ghcr.io/example/other@${digest}` });
        expect(result.status).not.toBe(0);
        expect(result.calls).toBe('');
      });
    }

    it('preserves toolkit artifact-only publication exclusions', () => {
      if (jobName === 'publish-toolkit') {
        expect(signing.if).toBe(publication.if);
        expect(installer.if).toBe(signing.if);
        expect(signing.if).toContain('backend-artifact-only');
      }
    });

    // Publishing must remain failed when signatures are absent or untrusted.
    it.each([{ MOCK_SIGN_STATUS: '1' }, { MOCK_VERIFY_STATUS: '1' }])(
      'propagates signing and verification failures: %j',
      (failure) => {
        expect(run(failure).status).not.toBe(0);
      },
    );

    it('rejects malformed registry digests before signing', () => {
      const result = run({ MOCK_DIGEST: 'latest' });
      expect(result.status).not.toBe(0);
      expect(result.calls).toBe('');
    });
  });
}
