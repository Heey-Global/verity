import { z } from 'zod';
import { sealMetadata, openMetadata, type BackupHostKeys } from '../crypto.js';
import { validateRepositoryName } from '../format.js';
import { objectIdSchema } from './contract.js';

const FILE =
  /^(?:repositories\/[0-9a-f-]{36}-r[1-9][0-9]{0,8}\/(?:header|keys)|revocations\/[0-9a-f-]{36}-k[1-9][0-9]{0,8}\/(?:checkpoint|[1-9][0-9]{0,15}))$/;

/**
 * What an entry's objects are, readable only with the recovery key. The snapshot's root is
 * signed but not encrypted in the local format, and its reference blocks are plain hash
 * lists, so both travel inside sealed envelopes and are rebuilt on download.
 */
const catalogSchema = z
  .object({
    kind: z.literal('remote-entry'),
    format: z.literal(1),
    repository: z.string().max(64),
    snapshot: z
      .object({
        sequence: z.number().int().positive().safe(),
        /** The local root envelope, base64. */
        root: z.string().max(3 * 1024 * 1024),
        /** Sealed copies of the root's reference blocks, in its order. */
        blocks: z.array(objectIdSchema).min(1).max(16384),
      })
      .strict()
      .optional(),
    files: z
      .array(z.object({ path: z.string().regex(FILE), object: objectIdSchema }).strict())
      .max(20000),
    /** The revocation journal's counter: unsigned locally, so it travels in here. */
    revocations: z.number().int().nonnegative().safe().optional(),
  })
  .strict();
export type RemoteCatalog = z.infer<typeof catalogSchema>;

export async function sealCatalog(host: BackupHostKeys, catalog: RemoteCatalog): Promise<Buffer> {
  return sealMetadata(host, Buffer.from(JSON.stringify(catalogSchema.parse(catalog))));
}
export async function openCatalog(
  recoveryKey: string,
  envelope: Uint8Array,
  signal?: AbortSignal,
): Promise<RemoteCatalog> {
  const bytes = await openMetadata(recoveryKey, envelope, signal);
  const catalog = catalogSchema.parse(JSON.parse(bytes.toString('utf8')));
  validateRepositoryName(catalog.repository);
  // Every named file belongs to this repository's installation and generation.
  const [installation, number] = [
    catalog.repository.slice(0, 36),
    catalog.repository.slice(catalog.repository.lastIndexOf('-r') + 2),
  ];
  for (const { path } of catalog.files)
    if (
      !path.startsWith(`repositories/${catalog.repository}/`) &&
      !path.startsWith(`revocations/${installation}-k${number}/`)
    )
      throw new Error('Remote catalog names a foreign file');
  return catalog;
}
