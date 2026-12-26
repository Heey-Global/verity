// `verity review run|mark` with a Server that reviews: the scripts run against a
// fake Verity server, for both the repository seed and the toolkit copy.
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const ROOTS = ['agent-seed/bin', 'features/verity-sandbox-toolkit/agent-seed/bin'] as const;
// Git's own variables point at the repository a hook runs in, never the fixture's.
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Handler = (body: Record<string, unknown>, reply: ServerResponse) => void;

const json = (status: number, payload: unknown) => (_: unknown, reply: ServerResponse) =>
  reply.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));

async function fixture(handler: Handler) {
  const root = mkdtempSync(join(tmpdir(), 'server-review-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      env: gitEnv,
    })
      .toString()
      .trim();
  git('init', '-q', '-b', 'feat/x');
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.test',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'x',
  );
  const head = git('rev-parse', 'HEAD');
  const capability = join(root, 'capability');
  writeFileSync(capability, 'cap\n');
  const calls: Record<string, unknown>[] = [];
  const server = createServer((request, reply) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      // Recorded and answered always; the tests assert after the script ended.
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(body) as Record<string, unknown>;
      } catch {
        parsed = { unparsable: body };
      }
      calls.push({ ...parsed, authorization: request.headers.authorization });
      if (request.headers.authorization !== 'Bearer cap' || 'unparsable' in parsed)
        return void reply.writeHead(400).end('{}');
      handler(parsed, reply);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing address');
  const run = (script: string, args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
      const child = spawn('bash', [resolve(REPO, script), ...args], {
        cwd: root,
        // A small environment: no proxy, no Verity settings of the shell running the tests.
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          HOME: root,
          VERITY_PROJECT_REVIEW_URL: `http://127.0.0.1:${address.port}/internal/project/review`,
          VERITY_GH_BROKER_CAPABILITY_FILE: capability,
          VERITY_SESSION_ID: 's1',
          VERITY_SERVER_REVIEW_POLL_SECONDS: '0',
          ...env,
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('error', reject);
      child.on('close', (code) => done({ code, stdout, stderr }));
      child.stdin.end();
    });
  return { root, head, calls, git, run };
}

const review = (head: string, state: string, findings: unknown[] = []) => ({
  review: {
    id: 'r1',
    state,
    round: 1,
    roundLimit: 3,
    branch: 'feat/x',
    baseSha: 'b'.repeat(40),
    headSha: head,
    findings,
    secretFindings: [],
    triage: [],
    error: null,
  },
});

describe.each(ROOTS)('server review (%s)', (bin) => {
  it('starts, waits for the review and prints its findings with their ids', async () => {
    let head = '';
    let polls = 0;
    const f = await fixture((body, reply) => {
      if (body.action === 'start') return json(202, review(head, 'running'))(body, reply);
      polls += 1;
      const finding = [{ id: 'F1', severity: 'HIGH', text: 'unchecked input' }];
      return json(200, review(head, polls < 2 ? 'running' : 'changes_requested', finding))(
        body,
        reply,
      );
    });
    head = f.head;
    const result = await f.run(`${bin}/verity-code-review`, ['run']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('round 1 of 3: changes_requested');
    expect(result.stdout).toContain('[F1] HIGH unchecked input');
    expect(f.calls.map((call) => call.action)).toEqual(['start', 'status', 'status']);
    expect(f.calls[0]).toEqual({ action: 'start', sessionId: 's1', authorization: 'Bearer cap' });
  });

  it('sends the triage and marks HEAD only when the review passed', async () => {
    let head = '';
    let state = 'changes_requested';
    const f = await fixture((body, reply) =>
      json(body.action === 'start' ? 202 : 200, review(head, state))(body, reply),
    );
    head = f.head;
    expect((await f.run(`${bin}/verity-code-review`, ['run'])).code).toBe(0);
    const marker = join(f.root, '.agents/.last-code-review-sha');
    const refused = await f.run(`${bin}/verity-code-review`, [
      'mark',
      '--decline',
      'F1',
      'bounded by the caller',
    ]);
    expect(refused.code).toBe(1);
    expect(existsSync(marker)).toBe(false);
    expect(f.calls.at(-1)).toEqual({
      action: 'mark',
      sessionId: 's1',
      reviewId: 'r1',
      triage: [{ findingId: 'F1', verdict: 'declined', reason: 'bounded by the caller' }],
      authorization: 'Bearer cap',
    });
    state = 'passed';
    const marked = await f.run(`${bin}/verity-code-review`, ['mark', '--accept', 'F2']);
    expect(marked.code).toBe(0);
    expect(readFileSync(marker, 'utf8').trim()).toBe(f.head);
  });

  it('records triage but refuses to mark once HEAD moved past the reviewed commit', async () => {
    let head = '';
    const f = await fixture((body, reply) =>
      json(body.action === 'start' ? 202 : 200, review(head, 'passed'))(body, reply),
    );
    head = f.head;
    expect((await f.run(`${bin}/verity-code-review`, ['run'])).code).toBe(0);
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.test',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'fix',
      ],
      {
        cwd: f.root,
        env: gitEnv,
      },
    );
    const result = await f.run(`${bin}/verity-code-review`, ['mark', '--accept', 'F1']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('triage recorded');
    expect(f.calls.at(-1)).toMatchObject({ action: 'mark', triage: [{ findingId: 'F1' }] });
    expect(existsSync(join(f.root, '.agents/.last-code-review-sha'))).toBe(false);
  });

  it('falls back to this sandbox when the server offers no review', async () => {
    for (const [status, body] of [
      [404, { message: 'Route POST:/internal/project/review not found' }],
      [503, { error: 'server code review is unavailable on this server', fallback: true }],
    ] as const) {
      const f = await fixture(json(status, body));
      const result = await f.run(`${bin}/verity-server-review`, ['run']);
      expect(result.code).toBe(3);
      expect(result.stderr).toContain('reviewing in this sandbox instead');
    }
  });

  it('hands over to the review in this sandbox on a server without the route', async () => {
    const f = await fixture(
      json(404, { message: 'Route POST:/internal/project/review not found' }),
    );
    // The sandbox's own mark, which knows no completed review here.
    const result = await f.run(`${bin}/verity-code-review`, ['mark', '--accept', 'F1']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('no completed review in this checkout');
  });

  it('fails on any other 404 instead of handing over', async () => {
    const f = await fixture(json(404, { error: 'review not found' }));
    const result = await f.run(`${bin}/verity-code-review`, ['run']);
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain('reviewing in this sandbox instead');
  });

  it('hands `run` over to the review in this sandbox, which needs its base', async () => {
    const f = await fixture(json(404, { error: 'not found' }));
    // No origin/main here: the sandbox's own review stops at once, after the handover.
    const result = await f.run(`${bin}/verity-code-review`, ['run']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('reviewing in this sandbox instead');
    expect(result.stderr).toContain('cannot resolve comparison with origin/main');
  });

  // The Server would pin the session's own branch and answer for the wrong repository.
  it('reviews another repository of the session in this sandbox without asking the server', async () => {
    const session = await fixture(json(500, {}));
    const other = await fixture(json(409, { error: 'The branch has no change.' }));
    const env = { VERITY_SESSION_WORKTREE: session.root };
    const run = await other.run(`${bin}/verity-code-review`, ['run'], env);
    expect(run.stderr).toContain("only the project's own repository");
    // No origin/main here: proof that the sandbox's own review took over.
    expect(run.stderr).toContain('cannot resolve comparison with origin/main');
    // A record of an earlier server review must not send the mark to the server.
    mkdirSync(join(other.root, '.agents'), { recursive: true });
    writeFileSync(join(other.root, '.agents/.last-server-review'), `r1 ${other.head}\n`);
    const mark = await other.run(`${bin}/verity-code-review`, ['mark'], env);
    expect(mark.stderr).toContain('no completed review in this checkout');
    expect(other.calls).toEqual([]);
  });

  // The review lock holds this clone's pushes: only the Server's receipt clears them.
  it('keeps the session repository with the server, from any of its worktrees', async () => {
    const f = await fixture(json(409, { error: 'The branch has no change to review.' }));
    const linked = join(f.root, 'linked');
    f.git('worktree', 'add', '-q', '-b', 'feat/y', linked);
    for (const worktree of [f.root, linked, join(f.root, 'missing')]) {
      const result = await f.run(`${bin}/verity-code-review`, ['run'], {
        VERITY_SESSION_WORKTREE: worktree,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('no change to review');
      expect(result.stderr).not.toContain('reviewing in this sandbox instead');
    }
    expect(f.calls).toHaveLength(3);
  });

  it('rejects a mistyped option or an unquoted reason instead of sending no triage', async () => {
    let head = '';
    const f = await fixture((body, reply) =>
      json(body.action === 'start' ? 202 : 200, review(head, 'changes_requested'))(body, reply),
    );
    head = f.head;
    expect((await f.run(`${bin}/verity-code-review`, ['run'])).code).toBe(0);
    const calls = f.calls.length;
    const mistyped = await f.run(`${bin}/verity-server-review`, ['mark', '--acept', 'F1']);
    expect(mistyped.code).toBe(1);
    expect(mistyped.stderr).toContain("unknown option '--acept'");
    const unquoted = await f.run(`${bin}/verity-server-review`, [
      'mark',
      '--decline',
      'F1',
      'bounded',
      'by',
      '3',
    ]);
    expect(unquoted.code).toBe(1);
    expect(unquoted.stderr).toContain('quote a reason');
    expect(f.calls).toHaveLength(calls);
  });

  it('marks HEAD for a review a person released', async () => {
    let head = '';
    const f = await fixture((body, reply) =>
      json(body.action === 'start' ? 202 : 200, review(head, 'overridden'))(body, reply),
    );
    head = f.head;
    expect((await f.run(`${bin}/verity-code-review`, ['run'])).code).toBe(0);
    expect((await f.run(`${bin}/verity-code-review`, ['mark'])).code).toBe(0);
    expect(readFileSync(join(f.root, '.agents/.last-code-review-sha'), 'utf8').trim()).toBe(f.head);
  });

  it('fails instead of falling back when the server drops the request', async () => {
    const f = await fixture((_, reply) => reply.socket?.destroy());
    const result = await f.run(`${bin}/verity-code-review`, ['run']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('did not answer in time');
  });

  it('fails instead of falling back when the code host is down', async () => {
    const f = await fixture(
      json(503, { error: 'The code host could not report the default branch.' }),
    );
    const result = await f.run(`${bin}/verity-code-review`, ['run']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('code host could not report');
  });

  it('refuses a refusal it cannot wait out, such as a branch without a change', async () => {
    const f = await fixture(json(409, { error: 'The branch has no change to review.' }));
    const result = await f.run(`${bin}/verity-code-review`, ['run']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('no change to review');
  });
});
