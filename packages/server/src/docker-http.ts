import type { HttpFetch, HttpResponse } from './github.js';

/**
 * The Docker Engine HTTP primitives shared by the Docker client and the modules
 * that add calls of their own: the typed error and the request helpers.
 */

export const DOCKER_ADDRESS_POOL_EXHAUSTED =
  'Docker network address pool exhausted. Configure a non-overlapping default-address-pools range with smaller per-network subnets (for example /24); existing networks retain their allocations.';

/** Mutually-exclusive typed errors so the {@link Provisioner}'s catch blocks can
 *  switch without re-parsing HTTP status codes. Wrapped in an {@link Error} so
 *  ESLint's `only-throw-error` is satisfied and stack traces work. */
export type DockerClientError =
  | { kind: 'image_not_found'; image: string; message: string }
  | { kind: 'container_not_found'; id: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'address_pool_exhausted'; message: string }
  | { kind: 'other'; status: number; message: string }
  | { kind: 'network'; cause: unknown }
  /** An image pull made no progress for its idle window (see
   *  {@link DockerClientOptions.pullIdleTimeoutMs}). The connection was open
   *  and nothing failed outright; the pull simply stopped moving. */
  | { kind: 'pull_stalled'; image: string; idleMs: number; message: string }
  /** An image pull was still moving when it reached its overall ceiling
   *  ({@link DockerClientOptions.pullTimeoutMs}). */
  | { kind: 'timeout'; image: string; timeoutMs: number; message: string };

export class DockerError extends Error {
  /** Discriminant tag — `kind` from the {@link DockerClientError} union. */
  readonly kind: DockerClientError['kind'];
  /** The full typed payload; switchable via `error.payload.kind`. */
  readonly payload: DockerClientError;
  /** Discriminant fields surfaced directly onto the Error so callers/tests can
   *  `toMatchObject({ kind, image })` without reaching into `.payload`. Provied-
   *  safe: only the variants carrying these fields set them; the others stay
   *  undefined (mirrors their absence in the variant). */
  readonly image?: string;
  readonly id?: string;
  readonly status?: number;
  override readonly cause?: unknown;
  constructor(err: DockerClientError) {
    super('message' in err ? err.message : err.kind);
    this.name = 'DockerError';
    this.kind = err.kind;
    this.payload = err;
    if (err.kind === 'image_not_found' || err.kind === 'pull_stalled' || err.kind === 'timeout')
      this.image = err.image;
    else if (err.kind === 'container_not_found') this.id = err.id;
    else if (err.kind === 'other') this.status = err.status;
    else if (err.kind === 'network') this.cause = err.cause;
  }
}

/** Init-shape narration of `fetch` so the docker client can construct
 *  request init per-call without `exactOptionalPropertyTypes`-strictness pain. */
export interface HttpFetchInit {
  method?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  body?: string;
  /** Ask the transport to resolve once headers arrive and expose `body` as a
   *  stream; see {@link HttpFetch}. */
  stream?: boolean;
}

/** Translate a raw `fetch` failure into a typed {@link DockerClientError}. */
export async function callDocker(
  doFetch: HttpFetch,
  url: string,
  method: string,
  timeoutMs: number,
  body?: unknown,
  stream = false,
): Promise<HttpResponse> {
  const init: HttpFetchInit = {
    method,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (stream) init.stream = true;
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  try {
    return await doFetch(url, init);
  } catch (cause) {
    throw new DockerError({ kind: 'network', cause });
  }
}

/** Read the Engine's `{"message": "..."}` body and map to the typed error.
 *  Returns a {@link DockerError} (already wrapped) so the throw sites stay
 *  `throw await toDockerError(...)` without an extra `new DockerError(...)`. */
export async function toDockerError(response: HttpResponse, id?: string): Promise<DockerError> {
  const err = await buildDockerErrorPayload(response, id);
  return new DockerError(err);
}

async function buildDockerErrorPayload(
  response: HttpResponse,
  id?: string,
): Promise<DockerClientError> {
  // 404 with a container id → container_not_found; otherwise treat as other.
  if (response.status === 404 && id !== undefined) {
    return { kind: 'container_not_found', id };
  }
  let message = `docker HTTP ${String(response.status)}`;
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === 'string') message = body.message;
  } catch {
    // Engine occasionally sends no JSON; keep the status-only message.
  }
  if (
    /all predefined address pools have been fully subnetted|could not find an available, non-overlapping IPv4 address pool/i.test(
      message,
    )
  )
    return { kind: 'address_pool_exhausted', message: DOCKER_ADDRESS_POOL_EXHAUSTED };
  if (response.status === 409) return { kind: 'conflict', message };
  if (response.status === 404) return { kind: 'other', status: 404, message };
  return { kind: 'other', status: response.status, message };
}
