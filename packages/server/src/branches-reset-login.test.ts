import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createGitBranchService } from './branches.js';
import { cleanupFailure } from './merge-cleanup.js';

// Real git on purpose: a fake accepts any argv, and that is how a fetch that could never
// log in went unnoticed. Every cleanup after a merge failed for private repositories.
it('fetches the merged base with the configured login', async () => {
  const logins: (string | undefined)[] = [];
  const remote = createServer((request, response) => {
    logins.push(request.headers.authorization);
    response.writeHead(request.headers.authorization ? 404 : 401, {
      'www-authenticate': 'Basic realm="git"',
    });
    response.end();
  });
  await new Promise<void>((resolve) => remote.listen(0, '127.0.0.1', resolve));
  const repo = mkdtempSync(join(tmpdir(), 'reset-login-'));
  // A helper of the machine running the test must not answer first.
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
  };
  try {
    const run = (...args: string[]) =>
      execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
    run('init', '-q', '-b', 'feat/x');
    run(
      ...['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'],
      ...['commit', '-q', '--allow-empty', '--no-verify', '-m', 'x'],
    );
    const { port } = remote.address() as AddressInfo;
    run('remote', 'add', 'origin', `http://127.0.0.1:${String(port)}/team/site.git`);
    run('config', 'credential.helper', '!echo username=agent; echo password=token; :');
    const git = async (args: readonly string[]) =>
      (await promisify(execFile)('git', [...args], { env })).stdout;
    // The server has no repository to offer; what counts is that git logged in.
    await expect(createGitBranchService({ git }).resetToMergedBase(repo)).rejects.toThrow();
    expect(logins).toContain(`Basic ${Buffer.from('agent:token').toString('base64')}`);
  } finally {
    remote.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

it.each([
  ['Proxy CONNECT aborted', 'connection'],
  ['Empty reply from server', 'connection'],
  ['Could not resolve host: example.com', 'connection'],
  ["could not read Username for 'https://example.com': terminal prompts disabled", 'permission'],
])('names the cause of a failed fetch: %s', (stderr, cause) => {
  expect(cleanupFailure(Object.assign(new Error('fetch'), { code: 128, stderr }))).toBe(cause);
});
