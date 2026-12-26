import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  MAX_REMOTE_CATALOG_BYTES,
  MAX_REMOTE_OBJECT_BYTES,
  MISSING_BATCH,
  REFERENCES_PER_PART,
  REMOTE_BACKUP_PATH,
  commitRequestSchema,
  objectIdSchema,
  remoteIdSchema,
  type CommitRequest,
  type RemoteEntry,
} from './contract.js';

export interface PendingEntry {
  parts: Map<number, Buffer>;
  catalog?: Buffer;
  committed?: { request: CommitRequest; entry: RemoteEntry };
}
export interface ReferenceRepository {
  objects: Map<string, Buffer>;
  entries: Map<string, PendingEntry>;
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * An in-memory service that follows docs/protocols/uplink-backup-v1.md, for tests of the
 * client. It keeps everything it receives in `received`, so a test can search it for data
 * the service must never see.
 */
export async function startReferenceServer(options: {
  key: string | Buffer;
  cert: string | Buffer;
  ecdhCurve?: string;
}) {
  const repositories = new Map<string, ReferenceRepository>();
  const received: Buffer[] = [];
  const requests: string[] = [];
  let token = 'token-1';
  /** Lets a test fail one request after it took effect, or instead of it. */
  let intercept: ((line: string) => 'drop-before' | 'drop-after' | undefined) | undefined;

  const server = createServer(
    {
      key: options.key,
      cert: options.cert,
      minVersion: 'TLSv1.3',
      ecdhCurve: options.ecdhCurve ?? 'X25519MLKEM768',
    },
    (request, response) => {
      void handle(request, response).catch(() => response.destroy());
    },
  );

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = Buffer.concat(parts);
    const line = `${request.method!} ${request.url!}`;
    received.push(Buffer.from(`${line}\n${JSON.stringify(request.headers)}\n`), body);
    requests.push(line);
    const action = intercept?.(line);
    if (action === 'drop-before') return void response.destroy();
    const [status, answer] = route(request, body);
    if (action === 'drop-after') return void response.destroy();
    response.writeHead(status, {
      'content-type': Buffer.isBuffer(answer) ? 'application/octet-stream' : 'application/json',
    });
    response.end(Buffer.isBuffer(answer) ? answer : JSON.stringify(answer));
  }

  function route(request: IncomingMessage, body: Buffer): [number, object] {
    if (request.headers.authorization !== `Bearer ${token}`) return [401, { code: 'unauthorized' }];
    const prefix = `${REMOTE_BACKUP_PATH}/repositories/`;
    if (!request.url!.startsWith(prefix)) return [404, { code: 'not_found' }];
    const [repositoryId, kind, id, tail, part] = request.url!.slice(prefix.length).split('/');
    if (!remoteIdSchema.safeParse(repositoryId).success) return [400, { code: 'invalid_request' }];
    let repository = repositories.get(repositoryId!);
    if (!repository)
      repositories.set(repositoryId!, (repository = { objects: new Map(), entries: new Map() }));
    const { objects, entries } = repository;
    const method = request.method!;

    if (kind === undefined && method === 'GET')
      return [
        200,
        {
          usedBytes: [...objects.values()].reduce((sum, bytes) => sum + bytes.length, 0),
          entries: [...entries.values()]
            .flatMap(({ committed }) => (committed ? [committed.entry] : []))
            .reverse(),
        },
      ];
    if (kind === 'objects' && id === 'missing' && method === 'POST') {
      const { ids } = JSON.parse(body.toString()) as { ids: string[] };
      if (ids.length > MISSING_BATCH) return [400, { code: 'invalid_request' }];
      return [200, { missing: ids.filter((item) => !objects.has(item)) }];
    }
    if (kind === 'objects' && objectIdSchema.safeParse(id).success) {
      if (method === 'GET') {
        const bytes = objects.get(id!);
        return bytes ? [200, bytes] : [404, { code: 'not_found' }];
      }
      if (body.length > MAX_REMOTE_OBJECT_BYTES || digest(body) !== id)
        return [400, { code: 'invalid_request' }];
      if (!body.includes('\n-> mlkem768x25519 ')) return [422, { code: 'post_quantum_required' }];
      objects.set(id, body);
      return [200, {}];
    }
    if (kind !== 'entries' || !remoteIdSchema.safeParse(id).success)
      return [404, { code: 'not_found' }];
    const entry = entries.get(id!) ?? { parts: new Map<number, Buffer>() };
    if (tail === 'catalog' && method === 'GET')
      return entry.committed ? [200, entry.catalog!] : [404, { code: 'not_found' }];
    if (tail === 'commit' && method === 'POST') {
      const parsed = commitRequestSchema.safeParse(JSON.parse(body.toString()));
      if (!parsed.success) return [400, { code: 'invalid_request' }];
      if (entry.committed)
        return JSON.stringify(entry.committed.request) === JSON.stringify(parsed.data)
          ? [200, entry.committed.entry]
          : [409, { code: 'conflict' }];
      const wanted = parsed.data;
      const ids = Buffer.concat(
        Array.from({ length: wanted.parts }, (_, index) => entry.parts.get(index) ?? Buffer.of()),
      );
      if (
        ids.length !== wanted.objects * 32 ||
        !entry.catalog ||
        digest(entry.catalog) !== wanted.catalogDigest
      )
        return [409, { code: 'conflict' }];
      for (let at = 0; at < ids.length; at += 32)
        if (!objects.has(ids.toString('hex', at, at + 32)))
          return [409, { code: 'missing_objects' }];
      const now = Date.now();
      entry.committed = {
        request: wanted,
        entry: {
          id: id!,
          type: wanted.type,
          committedAt: new Date(now).toISOString(),
          retainedUntil: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
        },
      };
      return [200, entry.committed.entry];
    }
    // A committed entry never changes.
    if (method !== 'PUT' || entry.committed) return [409, { code: 'conflict' }];
    if (tail === 'catalog' && body.length <= MAX_REMOTE_CATALOG_BYTES) entry.catalog = body;
    else if (tail === 'references' && body.length <= REFERENCES_PER_PART * 32)
      entry.parts.set(Number(part), body);
    else return [400, { code: 'invalid_request' }];
    entries.set(id!, entry);
    return [200, {}];
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `https://localhost:${String((server.address() as AddressInfo).port)}`,
    repositories,
    received,
    requests,
    token: () => token,
    rotateToken: () => {
      token = `token-${String(Number(token.slice(6)) + 1)}`;
    },
    intercept: (next: typeof intercept) => {
      intercept = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
