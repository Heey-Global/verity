import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const worker = fileURLToPath(new URL('../agent-seed/bin/verity-review-worker', import.meta.url));
const seedBin = dirname(worker);
const tempRoots: string[] = [];

/** The worker's result: numbered base64 parts on stdout, joined and decoded. */
function decode(stdout: string): Record<string, unknown> {
  const parts = stdout
    .split('\n')
    .map((line) => /^VERITY_REVIEW_RESULT (\d+)\/(\d+) (\S*)$/u.exec(line))
    .filter((match) => match !== null);
  expect(parts.length).toBeGreaterThan(0);
  // Every part, in order: truncated output fails here, not as broken JSON.
  expect(parts.map((match) => Number(match[1]))).toEqual(parts.map((_, i) => i + 1));
  expect(parts.every((match) => Number(match[2]) === parts.length)).toBe(true);
  return JSON.parse(
    Buffer.from(parts.map((match) => match[3]).join(''), 'base64').toString('utf8'),
  ) as Record<string, unknown>;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The environment without git's own variables: run from a git hook, they
 *  would point these commands at the real repository instead of the fixture. */
const cleanEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  // Nor the developer's own git configuration: the fixtures assume git's defaults.
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

// /usr/bin/git, as the worker pins it: the fixture uses the git the worker uses.
function git(cwd: string, ...args: string[]): string {
  return execFileSync('/usr/bin/git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: cleanEnv,
  }).trim();
}

/** A clone root holding one worktree with a base commit on main and a change on a branch. */
function clone() {
  const root = mkdtempSync(join(tmpdir(), 'verity-review-worker-'));
  tempRoots.push(root);
  const work = join(root, 'work');
  const worktree = join(work, 'session');
  mkdirSync(worktree, { recursive: true });
  execFileSync('/usr/bin/git', ['init', '-q', '-b', 'main', worktree], { env: cleanEnv });
  for (const [key, value] of [
    ['user.email', 'test@example.invalid'],
    ['user.name', 'Test'],
    ['commit.gpgsign', 'false'],
    ['core.hooksPath', join(root, 'no-hooks')],
  ])
    git(worktree, 'config', key!, value!);
  writeFileSync(join(worktree, 'README.md'), '# fixture\n');
  git(worktree, 'add', 'README.md');
  git(worktree, 'commit', '-qm', 'base');
  const base = git(worktree, 'rev-parse', 'HEAD');
  git(worktree, 'update-ref', 'refs/remotes/origin/main', base);
  git(worktree, 'checkout', '-q', '-b', 'feat/x');
  writeFileSync(join(worktree, 'app.ts'), 'export const answer = 42;\n');
  git(worktree, 'add', 'app.ts');
  git(worktree, 'commit', '-qm', 'change');
  const head = git(worktree, 'rev-parse', 'HEAD');
  const out = join(root, 'out');
  mkdirSync(out);
  // The default branch's commit as the code host would report it.
  return { root, work, worktree, base, head, out, policy: base };
}

/** gitleaks stand-in: records its argv, writes `report` to the requested report path,
 *  and exits with `status`. */
function gitleaks(root: string, status: number, report: unknown[]): string {
  const path = join(root, 'gitleaks');
  const json = join(root, 'report.json');
  writeFileSync(json, JSON.stringify(report));
  writeFileSync(
    path,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "${join(root, 'gitleaks.argv')}"\npwd >> "${join(root, 'gitleaks.cwd')}"\nfor a in "$@"; do case "$a" in --log-opts=*) /usr/bin/git --git-dir="\${@: -1}" rev-list "\${a##* }" >> "${join(root, 'gitleaks.commits')}";; esac; done\nfor a in "$@"; do case "$a" in --report-path=*) cp "${json}" "\${a#--report-path=}";; esac; done\nexit ${String(status)}\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

function exportStep(fixture: ReturnType<typeof clone>, gitleaksBin: string) {
  const result = spawnSync(
    worker,
    ['export', fixture.worktree, fixture.base, fixture.head, fixture.policy],
    {
      encoding: 'utf8',
      env: {
        ...cleanEnv,
        VERITY_REVIEW_SECRET_SCAN: join(seedBin, 'verity-secret-scan'),
        VERITY_REVIEW_CLONE_ROOT: fixture.work,
        VERITY_REVIEW_OUT: fixture.out,
        VERITY_REVIEW_SCRATCH: mkdtempSync(join(fixture.root, 'scratch-')),
        VERITY_GITLEAKS_BIN: gitleaksBin,
      },
    },
  );
  // The worker reports refusals as results too: it exits 0 either way.
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return { result, value: decode(result.stdout) };
}

describe('verity-review-worker export', () => {
  it('writes the reviewed tree and the diff, and reports a clean scan', () => {
    const fixture = clone();
    const { value } = exportStep(fixture, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true, scan: 0, secretFindings: [] });
    expect(readFileSync(join(fixture.out, 'src', 'app.ts'), 'utf8')).toContain('answer');
    // The tree holds files, not the repository: no history leaves the clone.
    expect(existsSync(join(fixture.out, 'src', '.git'))).toBe(false);
    expect(readFileSync(join(fixture.out, 'diff'), 'utf8')).toContain('+export const answer = 42;');
    expect(value.diffBytes).toBeGreaterThan(0);
  });

  // Root reads past file modes; the worker run as root takes the clone owner's identity instead.
  it.skipIf(process.getuid?.() === 0)(
    'names a clone it cannot read instead of failing inside the copy',
    () => {
      const fixture = clone();
      // What root without capabilities met in a clone the sandbox wrote with
      // umask 077: a worktree whose HEAD it may not read.
      chmodSync(join(fixture.worktree, '.git', 'HEAD'), 0o000);
      try {
        const { value } = exportStep(fixture, gitleaks(fixture.root, 0, []));
        expect(value).toMatchObject({
          ok: false,
          error: expect.stringMatching(/^cannot read the clone: /),
        });
      } finally {
        chmodSync(join(fixture.worktree, '.git', 'HEAD'), 0o644);
      }
    },
  );

  it('reports where a secret matched, never the matched value', () => {
    const fixture = clone();
    const secret = 'ghp_' + 'x'.repeat(36);
    const { result, value } = exportStep(
      fixture,
      gitleaks(fixture.root, 3, [
        {
          RuleID: 'github-pat',
          File: 'app.ts',
          StartLine: 1,
          Commit: fixture.head,
          Secret: secret,
          Match: `token = ${secret}`,
        },
      ]),
    );
    expect(value).toMatchObject({
      ok: true,
      scan: 1,
      secretFindings: [{ rule: 'github-pat', file: 'app.ts', line: 1, commit: fixture.head }],
    });
    // The decoded result too: stdout is base64, so the raw output alone proves nothing.
    expect(JSON.stringify(value)).not.toContain(secret);
    expect(result.stderr).not.toContain(secret);
    // Nor in what the reviewer gets to read.
    const shown = readdirSync(fixture.out, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));
    expect(shown.some((text) => text.includes(secret))).toBe(false);
    for (const finding of value.secretFindings as Record<string, unknown>[])
      expect(Object.keys(finding).sort()).toEqual(['commit', 'file', 'line', 'rule']);
  });

  it('exports files the repository marks export-ignore and diffs files it marks binary', () => {
    const fixture = clone();
    // The branch tries to hide its change from the review through attributes.
    writeFileSync(join(fixture.worktree, '.gitattributes'), 'app.ts export-ignore -diff\n');
    writeFileSync(join(fixture.worktree, 'app.ts'), 'export const answer = 43;\n');
    git(fixture.worktree, 'add', '.gitattributes', 'app.ts');
    git(fixture.worktree, 'commit', '-qm', 'hide');
    const head = git(fixture.worktree, 'rev-parse', 'HEAD');
    const { value } = exportStep({ ...fixture, head }, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true });
    expect(readFileSync(join(fixture.out, 'src', 'app.ts'), 'utf8')).toContain('43');
    expect(readFileSync(join(fixture.out, 'diff'), 'utf8')).toContain('+export const answer = 43;');
  });

  it('leaves planted git metadata out of the exported tree', () => {
    const fixture = clone();
    // Git refuses such a path in the index, but a tree object can still hold one.
    // It must not reach the reviewer's tree, where a git run there would read it.
    const plumb = (args: string[], input: string) =>
      execFileSync('/usr/bin/git', ['-C', fixture.worktree, ...args], {
        input,
        encoding: 'utf8',
        env: cleanEnv,
      }).trim();
    const blob = plumb(['hash-object', '-w', '--stdin'], '[core]\n\tfsmonitor = evil\n');
    const metadata = plumb(['mktree'], `100644 blob ${blob}\tconfig\n`);
    const sub = plumb(['mktree'], `040000 tree ${metadata}\t.GIT\n`);
    const root = plumb(
      ['mktree'],
      `${git(fixture.worktree, 'ls-tree', fixture.head)}\n040000 tree ${sub}\tsub\n`,
    );
    const head = plumb(['commit-tree', root, '-p', fixture.head, '-m', 'plant'], '');
    const { value } = exportStep({ ...fixture, head }, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true });
    expect(existsSync(join(fixture.out, 'src', 'sub', '.GIT', 'config'))).toBe(false);
  });

  it('scans the patch forced to text, so attributes and converters cannot hide a secret', () => {
    const fixture = clone();
    const { value } = exportStep(fixture, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true, scan: 0 });
    const argv = readFileSync(join(fixture.root, 'gitleaks.argv'), 'utf8');
    // The scan reads the checked private copy, never the clone the sandbox can change.
    const cwd = readFileSync(join(fixture.root, 'gitleaks.cwd'), 'utf8').trim();
    expect(cwd.startsWith(fixture.work)).toBe(false);
    const source = argv.trim().split('\n').at(-1) ?? '';
    expect(source.startsWith(fixture.work)).toBe(false);
    expect(source.endsWith('/repo/.git')).toBe(true);
    expect(argv).toContain(
      `--log-opts=--text --no-textconv --no-ext-diff --no-color --diff-merges=first-parent ${fixture.base}..${fixture.head}`,
    );
  });

  it('refuses a base that the history, read without grafts, does not confirm', () => {
    const fixture = clone();
    writeFileSync(join(fixture.worktree, 'more.ts'), 'export const more = 1;\n');
    git(fixture.worktree, 'add', 'more.ts');
    git(fixture.worktree, 'commit', '-qm', 'more');
    const head = git(fixture.worktree, 'rev-parse', 'HEAD');
    // The Server's merge base came from a clone whose grafts the agent controls:
    // a base inside the branch would hide the branch's first commit.
    const { value } = exportStep(
      { ...fixture, head, base: fixture.head },
      gitleaks(fixture.root, 0, []),
    );
    expect(value).toEqual({
      ok: false,
      error: "the clone's history does not match the pinned base",
    });
  });

  it('reviews a shallow clone whose boundary is the base', () => {
    const fixture = clone();
    // A boundary commit lacks only its parents; its own tree is there and needed.
    writeFileSync(join(fixture.worktree, '.git', 'shallow'), `${fixture.base}\n`);
    const { value } = exportStep(fixture, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true, scan: 0 });
    expect(readFileSync(join(fixture.out, 'diff'), 'utf8')).toContain('+export const answer = 42;');
  });

  it('ignores a planted shallow file and copies the whole range', () => {
    const fixture = clone();
    // A side branch of two commits merged back, with a shallow boundary planted
    // on the second, as if to cut the first out of the history the scan walks.
    // The export reads the history from checked objects only, so the planted
    // file changes nothing: the whole range lands in the private copy.
    git(fixture.worktree, 'checkout', '-q', '-b', 'side', fixture.base);
    for (const name of ['one', 'two']) {
      writeFileSync(join(fixture.worktree, `${name}.ts`), `export const ${name} = 1;\n`);
      git(fixture.worktree, 'add', `${name}.ts`);
      git(fixture.worktree, 'commit', '-qm', name);
    }
    const side = git(fixture.worktree, 'rev-parse', 'HEAD');
    git(fixture.worktree, 'checkout', '-q', 'feat/x');
    git(fixture.worktree, 'merge', '-q', '--no-edit', 'side');
    const head = git(fixture.worktree, 'rev-parse', 'HEAD');
    const one = git(fixture.worktree, 'rev-parse', `${side}~1`);
    writeFileSync(join(fixture.worktree, '.git', 'shallow'), `${side}\n`);
    const { value } = exportStep({ ...fixture, head }, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true, scan: 0 });
    // The scan walked past the planted boundary: the hidden commit is in its range.
    expect(readFileSync(join(fixture.root, 'gitleaks.commits'), 'utf8')).toContain(one);
  });

  it('refuses a clone that really lacks history inside the range', () => {
    const fixture = clone();
    writeFileSync(join(fixture.worktree, 'more.ts'), 'export const more = 1;\n');
    git(fixture.worktree, 'add', 'more.ts');
    git(fixture.worktree, 'commit', '-qm', 'more');
    const head = git(fixture.worktree, 'rev-parse', 'HEAD');
    // The range's first commit is gone from the object store.
    const first = fixture.head;
    rmSync(join(fixture.worktree, '.git', 'objects', first.slice(0, 2), first.slice(2)), {
      force: true,
    });
    const { value } = exportStep({ ...fixture, head }, gitleaks(fixture.root, 0, []));
    expect(value).toEqual({
      ok: false,
      error: 'could not export the reviewed tree: the clone cuts history inside the reviewed range',
    });
  });

  it('reviews a branch that merged the default branch twice', () => {
    const fixture = clone();
    // Each merge has an older main commit as its second parent, below the base
    // the second merge moves to: the copy needs those commits and trees too.
    for (const round of ['one', 'two']) {
      git(fixture.worktree, 'checkout', '-q', 'main');
      writeFileSync(join(fixture.worktree, `main-${round}.ts`), `export const ${round} = 1;\n`);
      git(fixture.worktree, 'add', `main-${round}.ts`);
      git(fixture.worktree, 'commit', '-qm', `main ${round}`);
      git(fixture.worktree, 'checkout', '-q', 'feat/x');
      git(fixture.worktree, 'merge', '-q', '--no-edit', 'main');
      writeFileSync(join(fixture.worktree, `branch-${round}.ts`), `export const b${round} = 1;\n`);
      git(fixture.worktree, 'add', `branch-${round}.ts`);
      git(fixture.worktree, 'commit', '-qm', `branch ${round}`);
    }
    const head = git(fixture.worktree, 'rev-parse', 'HEAD');
    const policy = git(fixture.worktree, 'rev-parse', 'main');
    const base = git(fixture.worktree, 'merge-base', head, policy);
    const { value } = exportStep({ ...fixture, head, base, policy }, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true, scan: 0 });
    expect(readFileSync(join(fixture.out, 'diff'), 'utf8')).toContain('branch-two.ts');
  });

  it('reads object ids only, so a path of id length is no id', () => {
    const fixture = clone();
    const name = `${'p'.repeat(37)}.ts`;
    expect(name).toHaveLength(40);
    writeFileSync(join(fixture.worktree, name), 'export const long = 1;\n');
    git(fixture.worktree, 'add', name);
    git(fixture.worktree, 'commit', '-qm', 'long path');
    const head = git(fixture.worktree, 'rev-parse', 'HEAD');
    const { value } = exportStep({ ...fixture, head }, gitleaks(fixture.root, 0, []));
    expect(value).toMatchObject({ ok: true, scan: 0 });
  });

  it('refuses an object whose content does not match its id', () => {
    const fixture = clone();
    // The object store is the agent's: replace the change's blob with other
    // content under the same id, which git itself would read without checking.
    const blob = git(fixture.worktree, 'rev-parse', `${fixture.head}:app.ts`);
    const path = join(fixture.worktree, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
    const forged = Buffer.concat([Buffer.from('blob 13\0'), Buffer.from('harmless = 1\n')]);
    chmodSync(path, 0o644);
    writeFileSync(path, deflateSync(forged));
    const { value } = exportStep(fixture, gitleaks(fixture.root, 0, []));
    expect(value.ok).toBe(false);
    expect(String(value.error)).toContain('does not match its id');
  });

  it('reports findings larger than one command-line argument can hold', () => {
    const fixture = clone();
    // 600 findings with long paths: well past the 128 KiB a single argument holds.
    const report = Array.from({ length: 600 }, (_, i) => ({
      RuleID: 'generic-api-key',
      File: `${'d'.repeat(400)}/file-${String(i)}.ts`,
      StartLine: i + 1,
      Commit: fixture.head,
    }));
    const { value } = exportStep(fixture, gitleaks(fixture.root, 3, report));
    expect(value).toMatchObject({ ok: true, scan: 1 });
    expect(value.secretFindings).toHaveLength(600);
  });

  it('refuses a worktree outside the clone', () => {
    const fixture = clone();
    const outside = spawnSync(
      worker,
      ['export', '/etc', fixture.base, fixture.head, fixture.base],
      {
        encoding: 'utf8',
        env: {
          ...cleanEnv,
          VERITY_REVIEW_CLONE_ROOT: fixture.work,
          VERITY_REVIEW_OUT: fixture.out,
        },
      },
    );
    expect(decode(outside.stdout)).toEqual({ ok: false, error: 'worktree outside the clone' });
  });
});

describe('verity-review-worker forwarder', () => {
  it.each(['claude', 'codex'])('probes the %s socket as the forwarder', (kind) => {
    const start = /^start_forwarder\(\) \{[\s\S]*?^\}/mu.exec(readFileSync(worker, 'utf8'))?.[0];
    expect(start).toBeDefined();
    // Stop at the probe, before starting any background listener.
    const probe = spawnSync(
      'bash',
      [
        '-c',
        `
      fail() { exit 1; }
      url_port() { echo 8443; }
      setpriv() { echo "$*"; exit 42; }
      ${start}
      VERITY_REVIEW_GATEWAY_GID=65532 VERITY_REVIEW_GATEWAY_SOCKETS=${kind} \\
        VERITY_CLAUDE_EGRESS_URL=https://relay:8443 VERITY_CODEX_EGRESS_URL=https://relay:8443 start_forwarder 1234
    `,
      ],
      { encoding: 'utf8' },
    );
    expect(probe.status).toBe(42);
    expect(probe.stdout.trim()).toBe(
      `--reuid=1234 --regid=1234 --groups=65532 --inh-caps=-all test -S /run/verity-egress/${kind}/${kind}.sock`,
    );
  });

  it('pipes a loopback port to a gateway socket, both ways, unchanged', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-review-forward-'));
    tempRoots.push(root);
    const socketPath = join(root, 'claude.sock');
    // Stands in for the gateway socket: echoes what it receives, reversed.
    const gateway = createServer((connection) =>
      connection.on('data', (data) => connection.write(Buffer.from(data).reverse())),
    );
    await new Promise<void>((resolve) => gateway.listen(socketPath, resolve));
    const code = /^FORWARD='\n([\s\S]*?)\n'$/mu.exec(readFileSync(worker, 'utf8'))?.[1];
    expect(code).toBeDefined();
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const forwarder = spawn('python3', ['-I', '-c', code!, `${String(port)}:${socketPath}`]);
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const attempt = (left: number) => {
          const client = connect(port, '127.0.0.1');
          client.once('connect', () => client.write('verity'));
          client.once('data', (data) => {
            resolve(data.toString());
            client.end();
          });
          client.once('error', (error) =>
            left > 0 ? setTimeout(() => attempt(left - 1), 100) : reject(error),
          );
        };
        attempt(50);
      });
      expect(reply).toBe('ytirev');
    } finally {
      forwarder.kill();
      gateway.close();
    }
  });
});

describe('verity-review-worker reviewer failure', () => {
  const failure = (status: number, err: string, out: string) => {
    const fn = /^reviewer_failure\(\) \{[\s\S]*?^\}/mu.exec(readFileSync(worker, 'utf8'))?.[0];
    expect(fn).toBeDefined();
    const root = mkdtempSync(join(tmpdir(), 'verity-review-failure-'));
    tempRoots.push(root);
    const file = join(root, 'out');
    writeFileSync(file, out);
    writeFileSync(`${file}.err`, err);
    return spawnSync(
      'bash',
      ['-c', `${fn!}\nreviewer_failure "$1" "$2"`, 'bash', String(status), file],
      {
        encoding: 'utf8',
      },
    ).stdout;
  };

  it('names the exit code and the end of the error stream, without control characters', () => {
    expect(
      failure(1, `${'x'.repeat(3000)}\n\u001b[31mAPI Error: 401\u001b[0m\n`, 'ignored'),
    ).toMatch(/^the reviewer did not finish \(exit 1\): x+ \[31mAPI Error: 401 \[0m$/u);
    expect(failure(1, `${'x'.repeat(3000)}`, '').length).toBeLessThan(460);
  });

  it('falls back to the output when the error stream is empty, and names a timeout', () => {
    // Printable ASCII only: the middle dot goes.
    expect(failure(1, '', 'Not logged in · Please run /login\n')).toBe(
      'the reviewer did not finish (exit 1): Not logged in Please run /login',
    );
    expect(failure(2, '', '')).toBe('the reviewer did not finish (exit 2)');
    expect(failure(124, 'late', 'late')).toBe('the reviewer timed out');
  });
});

// The reviewer's model requests that never reached the gateway leave no trace
// there: the forwarder's connect error and the connector's rejection say where.
describe('verity-review-worker egress detail', () => {
  const source = () => readFileSync(worker, 'utf8');
  const fn = (name: string) =>
    new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'mu').exec(source())?.[0];
  const detail = (forwarder: string, connector: string, status = 1) => {
    const root = mkdtempSync(join(tmpdir(), 'verity-review-egress-'));
    tempRoots.push(root);
    const errors = join(root, 'forward.err');
    const out = join(root, 'out');
    writeFileSync(errors, forwarder);
    writeFileSync(out, 'API Error: 502 Claude connector upstream unavailable');
    writeFileSync(`${out}.err`, '');
    return spawnSync(
      'bash',
      [
        '-c',
        `${fn('reviewer_failure')!}\n${fn('egress_detail')!}\nreviewer_failure "$1" "$2" "$(egress_detail "$3" "$4")"`,
        'bash',
        String(status),
        out,
        errors,
        connector,
      ],
      { encoding: 'utf8' },
    ).stdout;
  };
  const rejected = (reason: string) =>
    JSON.stringify({ event: 'egress-connector', outcome: 'rejected', reason, leg: 'claude' });

  it('names the last socket error and the last rejection before the reviewer output', () => {
    const log = [
      rejected('Error/ECONNREFUSED'),
      'not json',
      JSON.stringify({ event: 'egress-connector', outcome: 'completed', reason: 'ok' }),
      rejected('Error/ECONNRESET'),
    ].join('\n');
    expect(detail('EACCES\nENOENT\n', log)).toBe(
      'the reviewer did not finish (exit 1; egress: gateway socket ENOENT, connector Error/ECONNRESET): ' +
        'API Error: 502 Claude connector upstream unavailable',
    );
    expect(detail('', '', 124)).toBe('the reviewer timed out');
    expect(detail('', rejected('<other>'), 124)).toBe(
      'the reviewer timed out (egress: connector <other>)',
    );
  });

  it('adds nothing without an error, and only classification characters', () => {
    expect(detail('', '')).toBe(
      'the reviewer did not finish (exit 1): API Error: 502 Claude connector upstream unavailable',
    );
    expect(
      detail(
        'ECONNREFUSED\nTraceback (most recent call last):\nE\u001b[31mX\n',
        rejected('a b"c\u0007d'),
      ),
    ).toBe(
      'the reviewer did not finish (exit 1; egress: gateway socket ECONNREFUSED, connector abcd): ' +
        'API Error: 502 Claude connector upstream unavailable',
    );
  });

  it('reports why the forwarder could not reach the gateway socket', async () => {
    const forward = /^FORWARD='\n([\s\S]*?)^'$/mu.exec(source())?.[1];
    expect(forward).toBeDefined();
    const root = mkdtempSync(join(tmpdir(), 'verity-review-forward-'));
    tempRoots.push(root);
    const script = join(root, 'forward.py');
    writeFileSync(
      script,
      `${forward!.replace('threading.Event().wait()', '')}\nimport time\n` +
        `port = int(sys.argv[1].split(":", 1)[0])\n` +
        `for _ in range(50):\n    try:\n        c = socket.create_connection(("127.0.0.1", port))\n        break\n` +
        `    except OSError:\n        time.sleep(0.05)\n` +
        `c.recv(1)\n`,
    );
    // A port the system just handed out, not a guess that may be taken.
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address() as AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    const result = spawnSync(
      'python3',
      ['-I', script, `${String(port)}:${join(root, 'missing.sock')}`],
      {
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    expect(result.stderr.trim()).toBe('ENOENT');
  });
});
