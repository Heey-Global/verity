import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function legacyRetirement(f: { root: string; run: (args: string[]) => string }) {
  // Simulate the durable journal left by versions that retired orphans.
  const code = join(f.root, '.verity-sessions', 'code-s');
  const storage = join(f.root, '.git', 'verity-storage');
  mkdirSync(storage, { recursive: true });
  const sha = f.run(['-C', f.root, 'rev-parse', 'HEAD']).trim();
  writeFileSync(
    join(storage, 'retired-' + createHash('sha256').update(code).digest('hex') + '.json'),
    JSON.stringify({
      version: 1,
      sessionId: null,
      path: code,
      sha,
      branch: null,
      sidecar: null,
      locked: true,
    }),
  );
  return code;
}
