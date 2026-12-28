import { createHash, randomUUID } from 'node:crypto';
import { open, type FileHandle, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { CaptureFile } from './repository.js';
import { sourceReason } from './compact-issues.js';
import { BackupFileChangedError } from './capture-errors.js';
import { MAX_CHUNK, chunkContent } from './chunking.js';
import type { CompactRecord } from './compact-format.js';

// A candidate must come from the sanitized freeze. The digest covers the
// raw blob, without checkout filters or line-ending conversion.
type Candidate = Pick<Extract<CompactRecord, { type: 'blob' }>, 'git' | 'oid' | 'digest' | 'size'>;

// COPY streams cannot be rewound. Keep at most one file open, unlink its
// private spool immediately and publish no header until the read is stable.
export async function* compactFile(
  file: CaptureFile,
  run: string,
  signal: AbortSignal,
  candidate?: Candidate,
  onFailure?: (path: string, error: unknown) => void,
  charge?: (bytes: number) => Promise<void> | undefined,
  observeRule?: (contents: Buffer | undefined) => void,
): AsyncGenerator<CompactRecord> {
  const { path, mode, source } = file;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    let spool: FileHandle | undefined;
    let size = 0;
    const hash = createHash('sha256');
    const blocks: Buffer[] = [];
    try {
      try {
        let failed = false;
        async function* read() {
          try {
            yield* typeof source === 'function' ? source(attempt) : source;
          } catch (error) {
            if (!onFailure || !sourceReason(error) || error instanceof BackupFileChangedError)
              throw error;
            onFailure(path, error);
            failed = true;
          }
        }
        for await (const bytes of read()) {
          signal.throwIfAborted();
          if (!bytes.length) continue;
          if (charge) await charge(bytes.length);
          size += bytes.length;
          if (size > 2 ** 44) throw new Error('V2 restore size exceeded');
          hash.update(bytes);
          if (!spool && (size > MAX_CHUNK || blocks.length >= 256)) {
            const temp = join(run, randomUUID());
            spool = await open(temp, 'wx+', 0o600);
            await unlink(temp);
            for (const block of blocks) await spool.writeFile(block);
            blocks.length = 0;
          }
          if (spool) await spool.writeFile(bytes);
          else blocks.push(Buffer.from(bytes));
        }
        signal.throwIfAborted();
        if (failed) return;
        if (file.unstable?.() || (file.sizeBytes !== undefined && BigInt(size) !== file.sizeBytes))
          throw new BackupFileChangedError();
      } catch (error) {
        if (error instanceof BackupFileChangedError && typeof source === 'function' && attempt < 2)
          continue;
        if (error instanceof BackupFileChangedError && onFailure) {
          onFailure(path, error);
          return;
        }
        throw error;
      }
      observeRule?.(!spool && size <= 8192 ? Buffer.concat(blocks, size) : undefined);
      const digest = hash.digest('hex');
      if (candidate && size === candidate.size && digest === candidate.digest) {
        yield { type: 'blob', path, mode, size, digest, git: candidate.git, oid: candidate.oid };
        return;
      }
      yield { type: 'file', path, mode, size, digest };
      signal.throwIfAborted();
      if (spool) {
        const input = spool.createReadStream({ start: 0, autoClose: false, signal });
        for await (const chunk of chunkContent(
          input,
          path.startsWith('database/') ? 'copy' : 'file',
        )) {
          signal.throwIfAborted();
          yield { type: 'data', bytes: chunk.toString('base64') };
        }
      } else if (size)
        yield { type: 'data', bytes: Buffer.concat(blocks, size).toString('base64') };
      return;
    } finally {
      await spool?.close();
    }
  }
}
