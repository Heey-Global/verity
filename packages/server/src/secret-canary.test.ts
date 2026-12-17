import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

import { verifySecretCanary } from './secret-canary.js';

const run = promisify(execFile);

// The disposable CI runner owns privilege separation. Here the child must
// independently hash the injected bytes, so a wrong path or env name fails.
it('imports and releases one built-in value for HTTP, environment and file without Doppler', async () => {
  const deliveries = new Set<string>();
  const secretDir = await mkdtemp(join(tmpdir(), 'canary-files-'));
  const script = 'packages/server/src/doppler-secret-canary-env-hash.ts';
  try {
    await verifySecretCanary(true, secretDir, script, async (input) => {
      const [entry] = input.secrets;
      if (entry?.injection === undefined || input.secrets.length !== 1)
        throw new Error('unexpected injection');
      deliveries.add(entry.injection);
      if (entry.injection === 'file') {
        const directory = join(secretDir, input.correlationId);
        const path = join(directory, entry.env);
        expect(input.command).toEqual(['/usr/bin/sha256sum', path]);
        await mkdir(directory, { mode: 0o700 });
        await writeFile(path, Buffer.from(entry.secret, entry.encoding ?? 'utf8'), {
          mode: 0o600,
          flag: 'wx',
        });
        // The Linux canary runs sha256sum. Local hosts may lack GNU coreutils.
        const result = await run(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import { createHash } from 'node:crypto';
             import { readFileSync } from 'node:fs';
             console.log(createHash('sha256').update(readFileSync(process.argv[1])).digest('hex'));`,
            path,
          ],
          { env: {} },
        );
        return { exitCode: 0, ...result };
      }
      expect(input.entryScript?.path).toBe(resolve(script));
      expect(input.command[1]).toBe(resolve(script));
      const result = await run(process.execPath, [resolve(script)], {
        env: { [entry.env]: entry.secret },
      });
      return { exitCode: 0, ...result };
    });
    expect(deliveries).toEqual(new Set(['file', 'env']));
  } finally {
    await rm(secretDir, { recursive: true, force: true });
  }
});
