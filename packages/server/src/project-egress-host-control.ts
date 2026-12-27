import { hostFailureDiagnostic, refreshDiagnostic } from './project-egress-refresh-diagnostic.js';
import { protectedBuildCommand } from './project-egress-build.js';
import { protectedBuildFailure } from './project-egress-build-error.js';
import { DockerError } from './docker.js';
import { ProjectEgressInventoryError } from './project-egress-inventory-error.js';
import { createServer, type Server } from 'node:http';
import { lstat, chmod } from 'node:fs/promises';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { ProjectEgressHealthError, ProjectEgressHostRefusal } from './project-egress-health.js';
import type { ProtectedBuildHost } from './project-egress-build.js';
import {
  projectEgressHostRequest,
  ProjectEgressStartError,
  type ProjectEgressHost,
} from './project-egress-host.js';

/** Bind only below a pre-created, root-owned runtime directory. There is no TCP
 * listener and no endpoint accepting raw commands. The bearer key is projected
 * only to the trusted Server; Unix permissions are an additional boundary.
 */
export async function listenProjectEgressHost(options: {
  directory: string;
  token: string;
  controller: ProjectEgressHost;
  builds?: ProtectedBuildHost;
}): Promise<Server> {
  if (!/^[a-f0-9]{64}$/u.test(options.token)) throw new Error('Invalid host control key');
  const directory = await lstat(options.directory);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    directory.uid !== process.getuid?.() ||
    (directory.mode & 0o027) !== 0
  )
    throw new Error('Untrusted host control directory');
  const path = join(options.directory, 'control.sock');
  // Do not unlink an existing socket: a second process must never steal ownership.
  const expected = Buffer.from(`Bearer ${options.token}`);
  let pending = 0;
  const server = createServer(
    { maxHeaderSize: 4096, requestTimeout: 5000, headersTimeout: 5000 },
    (request, response) => {
      const correlationId = randomUUID();
      const rejectRequest = (status: number, reason: string) => {
        console.warn('verity: host control refused', {
          operation: 'undispatched',
          reason,
          status,
          correlationId,
        });
        response
          .writeHead(status, {
            'verity-host-reason': reason,
            'verity-host-reference': correlationId,
          })
          .end();
      };
      const provided = Buffer.from(request.headers.authorization ?? '');
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        rejectRequest(401, 'authentication_failed');
        request.resume();
        return;
      }
      if (
        request.method !== 'POST' ||
        !(request.url === '/v1/command' || (request.url === '/v1/build' && options.builds))
      ) {
        rejectRequest(404, 'invalid_request');
        request.resume();
        return;
      }
      if (pending >= 16) {
        rejectRequest(503, 'host_busy');
        request.resume();
        return;
      }
      pending++;
      let operation = 'invalid';
      void (async () => {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
          size += buffer.length;
          if (size > 32768) {
            rejectRequest(413, 'invalid_request');
            request.destroy();
            return;
          }
          chunks.push(buffer);
        }
        const controller = request.url === '/v1/build' ? options.builds! : options.controller;
        const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (request.url === '/v1/command') {
          const parsed = projectEgressHostRequest.safeParse(input);
          if (parsed.success) operation = parsed.data.operation;
        }
        if (request.url === '/v1/build') {
          const parsed = protectedBuildCommand.safeParse(input);
          if (parsed.success) operation = parsed.data.operation;
        }
        const result = await controller.execute(input);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
      })()
        .catch((error: unknown) => {
          const poolExhausted =
            error instanceof DockerError && error.kind === 'address_pool_exhausted';
          const buildFailure =
            request.url === '/v1/build'
              ? {
                  ...protectedBuildFailure(error),
                  ...(poolExhausted ? { reason: 'address_pool_exhausted' as const } : {}),
                  correlationId,
                }
              : undefined;
          if (buildFailure)
            console.warn('verity: protected build operation refused', {
              operation,
              ...buildFailure,
            });
          const reason =
            buildFailure?.reason ??
            (error instanceof ProjectEgressHostRefusal ||
            error instanceof ProjectEgressHealthError ||
            error instanceof ProjectEgressInventoryError
              ? error.reason
              : poolExhausted
                ? 'address_pool_exhausted'
                : operation === 'invalid'
                  ? 'invalid_request'
                  : 'operation_failed');
          if (!buildFailure)
            console.warn('verity: host control refused', {
              operation,
              reason,
              status: 409,
              correlationId,
              ...(operation === 'refresh-direct' &&
              error instanceof ProjectEgressHostRefusal &&
              (error.cause !== undefined || reason === 'direct_transport_changed')
                ? {
                    diagnostic: refreshDiagnostic(error),
                  }
                : operation === 'start' || operation === 'connect'
                  ? { diagnostic: hostFailureDiagnostic(error) }
                  : {}),
            });
          if (!response.headersSent) response.writeHead(409);
          const outcomeUnknown =
            (operation === 'start' || operation === 'connect') &&
            (error instanceof ProjectEgressStartError
              ? !error.containmentConfirmed
              : error instanceof AggregateError);
          response.end(
            JSON.stringify({
              error: 'host operation refused',
              ...(operation === 'start' || operation === 'connect' ? { outcomeUnknown } : {}),
              ...(operation === 'refresh-direct' &&
              error instanceof ProjectEgressHostRefusal &&
              (reason === 'direct_refresh_transient' || reason === 'direct_refresh_failed')
                ? { outcomeUnknown: false }
                : {}),
              ...buildFailure,
              reason,
              correlationId,
            }),
          );
        })
        .finally(() => {
          pending--;
        });
    },
  );
  server.maxConnections = 16;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  try {
    await chmod(path, 0o660);
  } catch (error) {
    server.close();
    throw error;
  }
  return server;
}
