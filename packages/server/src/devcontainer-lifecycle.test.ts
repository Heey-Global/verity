import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { defaultContainerCommandRunner } from './devcontainer-lifecycle.js';

const roots: string[] = [];
const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A `docker` on PATH that runs the `sh -lc` script it was given, with its stdin. */
function fakeDocker() {
  const root = mkdtempSync(join(tmpdir(), 'verity-fake-docker-'));
  roots.push(root);
  const docker = join(root, 'docker');
  writeFileSync(docker, '#!/bin/sh\nfor last in "$@"; do :; done\nexec sh -c "$last"\n');
  chmodSync(docker, 0o755);
  process.env.PATH = `${root}:${originalPath ?? ''}`;
  return root;
}

const base = { containerName: 'sandbox', dockerHost: 'unix:///docker.sock' };

describe('defaultContainerCommandRunner input', () => {
  it('streams the input file to the command', async () => {
    const root = fakeDocker();
    const input = join(root, 'input');
    writeFileSync(input, 'pack bytes');
    const result = await defaultContainerCommandRunner({
      ...base,
      command: 'cat',
      inputFile: input,
    });
    expect(result.stdout).toBe('pack bytes');
  });

  it('handles a command that exits without reading a large input', async () => {
    const root = fakeDocker();
    const input = join(root, 'input');
    writeFileSync(input, Buffer.alloc(1024 * 1024));

    await expect(
      defaultContainerCommandRunner({ ...base, command: 'exit 0', inputFile: input }),
    ).resolves.toMatchObject({ stdout: '' });
  });

  // Without this, a missing pack surfaces as an unrelated failure of the reader.
  it('reports a failure to read the input instead of the command result', async () => {
    const root = fakeDocker();
    await expect(
      defaultContainerCommandRunner({
        ...base,
        command: 'cat >/dev/null',
        inputFile: join(root, 'missing'),
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
