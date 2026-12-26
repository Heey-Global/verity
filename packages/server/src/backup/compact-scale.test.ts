import { randomUUID } from 'node:crypto';
import { mkdtemp, stat, statfs, rm, opendir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { it, expect } from 'vitest';
import { generateBackupKeys } from './crypto.js';
import { CompactStore } from './compact-store.js';
import { digest, type CompactRecord } from './compact-format.js';
import { readRecovery } from './recovery-source.js';

it.skipIf(process.env.VERITY_COMPACT_SCALE !== '1')(
  'recovers one million synthetic files after reopening the store',
  async () => {
    const base = await mkdtemp(resolve('.cache/compact-scale-'));
    try {
      const fs = await statfs(base, { bigint: true });
      if (fs.bavail * fs.bsize < 8n * 1024n ** 3n || fs.ffree < 1100000n)
        throw new Error('Insufficient scale test resources');
      const installationId = randomUUID(),
        repository = installationId + '-r1',
        capturedAt = new Date().toISOString();
      const { host, recoveryKey } = await generateBackupKeys();
      const state = join(base, 'state');
      async function* records(run: number): AsyncGenerator<CompactRecord> {
        yield {
          type: 'capture',
          release: 'test',
          schema: 'test',
          startedAt: capturedAt,
          finishedAt: capturedAt,
          databaseAt: capturedAt,
          barrierMs: 1,
          sourceRoot: '/source',
          architecture: 'amd64',
          image: 'ghcr.io/heey-global/verity/verity-server@sha256:' + 'a'.repeat(64),
          installationId,
          keyGeneration: 1,
          caKeyPath: 'identity/ca-key.age',
        };
        for (let i = 0; i < 1000000; i++) {
          const path =
            'knowledge/' +
            String(i)
              .padStart(6, '0')
              .replace(/^(...)/, '$1/');
          const bytes = Buffer.from(i === 999999 ? 'run' + String(run) : String(i));
          yield { type: 'file', path, size: bytes.length, digest: digest(bytes), mode: 0o600 };
          yield { type: 'data', bytes: bytes.toString('base64') };
        }
        yield { type: 'finished', finishedAt: capturedAt };
      }
      async function size(path: string): Promise<number> {
        let bytes = 0;
        for await (const entry of await opendir(path))
          bytes += entry.isDirectory()
            ? await size(join(path, entry.name))
            : (await stat(join(path, entry.name))).size;
        return bytes;
      }
      let previous = 0;
      for (const sequence of [1, 2]) {
        const start = Date.now();
        await new CompactStore(base, state, repository, host).write(
          { sequence, kind: 'manual', capturedAt },
          records(sequence),
        );
        const current = await size(join(base, 'compact-v2'));
        console.info({ sequence, ms: Date.now() - start, added: current - previous });
        if (sequence === 2) expect(current - previous).toBeLessThan(previous / 2);
        previous = current;
      }
      await rm(state, { recursive: true });
      const started = Date.now();
      const snapshot = await readRecovery(
        { source: base, repository, sequence: 2, format: 2, kind: 'manual' },
        recoveryKey,
      );
      expect(snapshot.files).toBe(1000000);
      const staged = await snapshot.stage(base);
      try {
        console.info({ recoveryMs: Date.now() - started });
        let count = 0;
        for await (const dir of await opendir(join(staged.tree, 'knowledge'))) {
          const path = join(staged.tree, 'knowledge', dir.name);
          for await (const file of await opendir(path)) {
            const index = Number(dir.name + file.name);
            if (
              (await readFile(join(path, file.name), 'utf8')) !==
              (index === 999999 ? 'run2' : String(index))
            )
              throw new Error('Incorrect restored bytes');
            count++;
          }
        }
        expect(count).toBe(1000000);
      } finally {
        await staged.dispose();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  },
  7200000,
);
