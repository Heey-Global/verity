import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const finalizer = 'scripts/finalize-server-production.sh';

/** Every command that creates or edits a GitHub release, from workflows and scripts. */
function releaseCommands(): { file: string; command: string }[] {
  const files = [
    ...readdirSync('.github/workflows').map((name) => join('.github/workflows', name)),
    ...readdirSync('scripts', { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.(?:sh|ts|mjs)$/.test(name) && !/\.test\.\w+$/.test(name))
      .map((name) => join('scripts', name)),
  ];
  return files.flatMap((file) => {
    const source = readFileSync(file, 'utf8').replace(/\\\n\s*/g, ' ');
    const shell = source.match(/^(?!\s*#).*\bgh release (?:edit|create)\b.*$/gm) ?? [];
    const calls = source.match(/\bgh\(\s*'release',\s*'(?:edit|create)',[\s\S]*?\);/g) ?? [];
    return [...shell, ...calls.map((call) => call.replace(/',\s*/g, "' "))].map((command) => ({
      file,
      command,
    }));
  });
}

describe('release titles and the "Latest" badge', () => {
  const commands = releaseCommands();

  it('decides about "Latest" in every release command and grants it only to production Servers', () => {
    // Without the flag GitHub moves the badge to any new stable release, and
    // nothing in the run turns red.
    expect(commands.length).toBeGreaterThan(0);
    const undecided = commands.filter(({ command }) => !/--latest=(?:true|false)\b/.test(command));
    expect(undecided).toEqual([]);
    const granted = commands.filter(({ command }) => command.includes('--latest=true'));
    expect(granted.map(({ file }) => file)).toEqual([finalizer]);
    expect(granted[0]?.command).toContain('--prerelease=false');
  });

  it('titles component releases like their tag', () => {
    const publishes = commands.filter(
      ({ command }) => /\bcreate\b/.test(command) || command.includes('--draft=false'),
    );
    const mobileOta = publishes.filter(({ file }) => file === 'scripts/mobile-ota-release.ts');
    expect(mobileOta).toHaveLength(3);
    for (const { command } of mobileOta) expect(command).toMatch(/'--title'\s+candidate\.tag,/);

    const workflow = publishes.filter(({ file }) => file === '.github/workflows/release.yml');
    const native = workflow.filter(({ command }) => command.includes('"$MOBILE_TAG"'));
    expect(native).toHaveLength(1);
    expect(native[0]?.command).toContain('--title "$MOBILE_TAG"');

    const source = readFileSync('.github/workflows/release.yml', 'utf8');
    const website = source.slice(source.indexOf('- name: Publish verified website release'));
    expect(/gh release edit.*/.exec(website)?.[0]).toContain('--title "$TAG"');
  });

  it('leaves the Server title to Release Please, which already uses the plain tag', () => {
    const config = JSON.parse(readFileSync('release-please-config.backend.json', 'utf8')) as {
      packages: Record<string, { 'include-component-in-tag'?: boolean }>;
    };
    expect(
      Object.values(config.packages).map((entry) => entry['include-component-in-tag']),
    ).toEqual([false]);
  });
});

describe('Server production finalization', () => {
  /** Runs the real finalizer; the first edit fails when `interrupt` is set. */
  function finalize({ artifactOnly = false, interrupt = false } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'verity-latest-'));
    try {
      mkdirSync(join(root, 'bin'));
      writeFileSync(join(root, 'labels'), 'autorelease: tagged\n');
      writeFileSync(join(root, 'edits'), '');
      writeFileSync(
        join(root, 'bin/gh'),
        `#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'release view')
    if [[ "$*" == *isPrerelease* ]]; then
      grep -q -- '--prerelease=false ok' "$ROOT/edits" && echo false || echo true
    else echo false; fi ;;
  'release edit')
    if [[ -e "$ROOT/interrupt" ]]; then rm "$ROOT/interrupt"; exit 1; fi
    printf '%s\\n' "$*" '--prerelease=false ok' >> "$ROOT/edits" ;;
  'api --paginate') echo 7 ;;
  api\\ */labels) cat "$ROOT/labels" ;;
  *) echo "unexpected gh $*" >&2; exit 2 ;;
esac
`,
      );
      chmodSync(join(root, 'bin/gh'), 0o755);
      if (interrupt) writeFileSync(join(root, 'interrupt'), '');
      const run = () =>
        spawnSync('bash', [finalizer], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
            ROOT: root,
            TAG: 'v1.2.3',
            GITHUB_REPOSITORY: 'example/repo',
            ARTIFACT_ONLY: String(artifactOnly),
          },
        });
      const attempts = [run(), ...(interrupt ? [run()] : [])];
      const edits = readFileSync(join(root, 'edits'), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('release edit'));
      return { statuses: attempts.map(({ status }) => status), edits };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('marks the approved version as stable and "Latest" in one request', () => {
    expect(finalize()).toEqual({
      statuses: [0],
      edits: ['release edit v1.2.3 --draft=false --prerelease=false --latest=true'],
    });
  });

  it('completes "Latest" on a retry after an interrupted publication', () => {
    const { statuses, edits } = finalize({ interrupt: true });
    expect(statuses[0]).not.toBe(0);
    expect(statuses[1]).toBe(0);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toContain('--latest=true');
  });

  it('keeps artifact-only bridges away from "Latest"', () => {
    const { statuses, edits } = finalize({ artifactOnly: true });
    expect(statuses).toEqual([0]);
    expect(edits[0]).toContain('--latest=false');
  });
});
