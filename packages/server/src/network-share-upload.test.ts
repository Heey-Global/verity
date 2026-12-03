import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createFakeShare, FAKE_TARGET } from './network-share-smb.test-helper.js';
import { uploadFromWorktree } from './network-share-upload.js';

async function hash(path: string) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) digest.update(chunk);
  return digest.digest('hex');
}

it('uploads a workspace binary above 100 MB without replacing the destination', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'verity-share-upload-'));
  const share = createFakeShare();
  try {
    await mkdir(join(workspace, 'exports'));
    const source = join(workspace, 'exports', 'large.pdf');
    await writeFile(source, Buffer.from([0xff, 0x00, 0x81]));
    await truncate(source, 100_000_001);
    const client = share.client();
    const upload = (path: string) =>
      uploadFromWorktree(workspace, path, (local, size, verify) =>
        client.upload(FAKE_TARGET, 'new.pdf', local, size, verify),
      );
    expect(await upload('exports/large.pdf')).toBe(100_000_001);
    expect(await hash(join(share.root, 'new.pdf'))).toBe(await hash(source));
    await expect(upload('exports/large.pdf')).rejects.toMatchObject({ code: 'already_exists' });
    await symlink(source, join(workspace, 'alias'));
    await expect(upload('alias')).rejects.toThrow();
  } finally {
    share.remove();
    await rm(workspace, { recursive: true, force: true });
  }
});
