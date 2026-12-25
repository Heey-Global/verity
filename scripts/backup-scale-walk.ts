// Invoked only against the synthetic tree created by backup-scale.py.
import { captureTree } from '../packages/server/src/backup/filesystem.js';

const start = performance.now();
let emitted = 0;
try {
  for await (const entry of captureTree(process.argv[2]!, {
    prefix: 'projects',
    excludeRegenerable: true,
    onExcluded() {},
    onGit() {},
  })) {
    if (entry.path) emitted++;
  }
  throw new Error('Expected the V1 tree limit');
} catch (error) {
  if (!(error instanceof Error) || error.message !== 'Backup path count exceeds limit') throw error;
  console.log(
    JSON.stringify({
      v1: error.message,
      emitted,
      elapsedMs: performance.now() - start,
      peakKiB: process.resourceUsage().maxRSS,
    }),
  );
}
