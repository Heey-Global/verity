import { providerBindingRecordSchema, type ProviderBindingRecord } from '@verity/secret-contracts';

/**
 * Doppler value retrieval (ADR 0034). The Safe service fetches project secret values here;
 * the Server's dormant Secret Job resolver reuses the same download while it keeps its path.
 */

/** The response shape the download reads; global `fetch` satisfies it. */
export interface DopplerHttpResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
}
export type DopplerFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<DopplerHttpResponse>;

/** Transport knobs of one download; production leaves every one at its default. */
export interface DopplerDownloadOptions {
  fetch?: DopplerFetch;
  /** Security pin; any value other than Doppler's production origin is rejected at startup. */
  apiOrigin?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxAttempts?: number;
  retryDelayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
  /**
   * Ends the download early: no further attempt or retry pause starts once it fires, and the
   * running attempt is abandoned. The caller's deadline across several downloads, or the
   * caller going away. Reported as a Doppler request timeout.
   */
  signal?: AbortSignal;
}

export const DOPPLER_API_ORIGIN = 'https://api.doppler.com';
export const DOPPLER_DEFAULT_TIMEOUT_MS = 15_000;
export const DOPPLER_MAX_RESPONSE_BYTES = 1_048_576;
const DOPPLER_MAX_ATTEMPTS = 3;
const DOPPLER_RETRY_DELAY_MS = 250;
export const DOPPLER_MAX_TIMEOUT_MS = 2 ** 32 - 1;
export const DOPPLER_SECRET_NAME = /^[A-Z][A-Z0-9_]*$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Every phase a secret resolution can fail in; the Safe's error frames carry one. */
export const DOPPLER_SECRET_RESOLUTION_PHASES = [
  'project configuration',
  'secret alias',
  'Doppler connection',
  'Doppler binding',
  'Doppler authentication',
  'Doppler request start',
  'Doppler request timeout',
  'Doppler response status',
  'Doppler response format',
  /** The Safe service that fetches the values could not be reached or is outdated. */
  'Secret Safe connection',
] as const;

export type DopplerSecretResolutionPhase = (typeof DOPPLER_SECRET_RESOLUTION_PHASES)[number];

export class DopplerSecretResolutionError extends Error {
  constructor(
    message: string,
    readonly phase?: DopplerSecretResolutionPhase,
    readonly httpStatus?: number,
    readonly projectConfiguration?: string,
  ) {
    super(message);
    this.name = 'DopplerSecretResolutionError';
  }
}

export function dopplerResolutionRejected(
  phase: DopplerSecretResolutionPhase = 'project configuration',
  context?: { binding?: ProviderBindingRecord | undefined; httpStatus?: number },
): DopplerSecretResolutionError {
  const status = context?.httpStatus;
  const statusText = status === undefined ? '' : ` (HTTP ${String(status)})`;
  const configuration =
    context?.binding === undefined
      ? ''
      : `, project configuration \`${context.binding.id}@v${String(context.binding.version)}\``;
  return new DopplerSecretResolutionError(
    `Secret resolution failed during ${phase}${statusText}${configuration}. No secret value was exposed.`,
    phase,
    status,
    context?.binding === undefined
      ? undefined
      : `${context.binding.id}@v${String(context.binding.version)}`,
  );
}

/**
 * The config answered, and simply holds nothing under this name. Kept separate
 * from {@link dopplerResolutionRejected} so the ad-hoc path can name it: there the caller chose
 * the name, so echoing it reveals nothing it did not already have. The catalog
 * path never lets this escape — a provider key it derived from an alias is not
 * the caller’s to learn.
 */
export class DopplerSecretAbsentError extends DopplerSecretResolutionError {
  constructor(readonly secretName: string) {
    super(
      `Secret resolution failed during secret alias: no secret named ${secretName} is available to this project. No secret value was exposed.`,
      'secret alias',
    );
  }
}

class DopplerTransientResponseError extends Error {}

/**
 * Do not rely on an HTTP adapter to cooperate with AbortSignal. Native fetch normally does, but a
 * wedged dispatcher or DNS implementation can leave its promise pending after the signal fires.
 * The resolver owns the deadline, so it must also own the promise that observes it.
 */
function raceAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  const reason = (): Error =>
    signal.reason instanceof Error ? signal.reason : new Error('Doppler request timed out');
  if (signal.aborted) return Promise.reject(reason());
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => {
      signal.removeEventListener('abort', aborted);
      reject(reason());
    };
    signal.addEventListener('abort', aborted, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener('abort', aborted);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', aborted);
        reject(error instanceof Error ? error : new Error('Doppler request failed'));
      },
    );
  });
}

export async function readBoundedDopplerBody(
  response: DopplerHttpResponse,
  maxResponseBytes: number,
  binding?: ProviderBindingRecord,
  signal?: AbortSignal,
): Promise<string> {
  const declaredHeader = response.headers?.get('content-length');
  if (declaredHeader !== undefined && declaredHeader !== null) {
    if (!/^(0|[1-9]\d*)$/.test(declaredHeader))
      throw dopplerResolutionRejected('Doppler response format', { binding });
    const declared = Number(declaredHeader);
    if (!Number.isSafeInteger(declared) || declared > maxResponseBytes)
      throw dopplerResolutionRejected('Doppler response format', { binding });
  }
  if (response.body !== undefined && response.body !== null) {
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxResponseBytes) {
          await reader.cancel();
          throw dopplerResolutionRejected('Doppler response format', { binding });
        }
        // Wrap the stream-owned bytes without copying so the finally below wipes the actual chunk.
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } catch (error) {
      for (const chunk of chunks) chunk.fill(0);
      if (error instanceof DopplerSecretResolutionError) throw error;
      if (signal?.aborted === true)
        throw dopplerResolutionRejected('Doppler request timeout', { binding });
      throw new DopplerTransientResponseError();
    } finally {
      reader.releaseLock();
    }
    const combined = Buffer.concat(chunks, total);
    try {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(combined);
      } catch {
        throw dopplerResolutionRejected('Doppler response format', { binding });
      }
    } finally {
      combined.fill(0);
      for (const chunk of chunks) chunk.fill(0);
    }
  }
  // Buffering adapters cannot enforce a trustworthy bound when an upstream understates or omits
  // Content-Length. Reject them outright; production's native fetch always supplies a body stream.
  throw dopplerResolutionRejected('Doppler response format', { binding });
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function downloadDopplerSecrets(
  binding: ProviderBindingRecord,
  providerKeys: readonly string[],
  tokenBytes: Uint8Array,
  options: DopplerDownloadOptions,
): Promise<Map<string, Uint8Array>> {
  try {
    let token: string;
    try {
      token = utf8.decode(tokenBytes).trim();
    } catch {
      throw dopplerResolutionRejected('Doppler authentication', { binding });
    }
    if (token.length === 0 || token.includes('\0'))
      throw dopplerResolutionRejected('Doppler authentication', { binding });

    const timeoutMs = options.timeoutMs ?? DOPPLER_DEFAULT_TIMEOUT_MS;
    const maxResponseBytes = options.maxResponseBytes ?? DOPPLER_MAX_RESPONSE_BYTES;
    const url = new URL(
      `${options.apiOrigin ?? DOPPLER_API_ORIGIN}/v3/configs/config/secrets/download`,
    );
    url.searchParams.set('project', binding.dopplerProject);
    url.searchParams.set('config', binding.dopplerConfig);
    url.searchParams.set('format', 'json');
    // Ask Doppler for exactly the approved keys. This is defense in depth: even if response handling
    // regresses, unrelated config secrets were never downloaded into the Verity process.
    url.searchParams.set('secrets', [...providerKeys].sort().join(','));

    const doFetch: DopplerFetch = options.fetch ?? ((input, init) => fetch(input, init));
    const external = options.signal;
    // A function, not a narrowed property: the signal can fire during any await below.
    const isCancelled = (): boolean => external?.aborted === true;
    const cancelled = (): DopplerSecretResolutionError =>
      dopplerResolutionRejected('Doppler request timeout', { binding });
    const maxAttempts = options.maxAttempts ?? DOPPLER_MAX_ATTEMPTS;
    const retryDelayMs = options.retryDelayMs ?? DOPPLER_RETRY_DELAY_MS;
    const pause =
      options.sleep ??
      ((delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
    // A retry pause ends as soon as the caller cancels, rather than sleeping it out.
    const sleep = async (delayMs: number): Promise<void> => {
      if (external === undefined) return pause(delayMs);
      try {
        await raceAbort(pause(delayMs), external);
      } catch {
        throw cancelled();
      }
    };
    let response: DopplerHttpResponse | undefined;
    let responseSignal: AbortSignal | undefined;
    let raw: string | undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (isCancelled()) throw cancelled();
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = external === undefined ? timeout : AbortSignal.any([timeout, external]);
      try {
        response = await raceAbort(
          doFetch(url.toString(), {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${token}`,
              'User-Agent': 'verity',
            },
            signal,
          }),
          signal,
        );
        responseSignal = signal;
      } catch {
        if (isCancelled()) throw cancelled();
        if (signal.aborted) {
          if (attempt === maxAttempts)
            throw dopplerResolutionRejected('Doppler request timeout', { binding });
          await sleep(retryDelayMs * attempt);
          continue;
        }
        if (attempt === maxAttempts)
          throw dopplerResolutionRejected('Doppler request start', { binding });
        await sleep(retryDelayMs * attempt);
        continue;
      }
      if (response.ok) {
        try {
          raw = await raceAbort(
            readBoundedDopplerBody(response, maxResponseBytes, binding, responseSignal),
            responseSignal,
          );
          break;
        } catch (error) {
          if (isCancelled()) throw cancelled();
          const timedOut = responseSignal.aborted;
          const retryable =
            timedOut ||
            error instanceof DopplerTransientResponseError ||
            (error instanceof DopplerSecretResolutionError &&
              error.phase === 'Doppler request timeout');
          if (!retryable) throw error;
          if (attempt === maxAttempts) {
            if (timedOut) throw dopplerResolutionRejected('Doppler request timeout', { binding });
            throw error;
          }
          response = undefined;
          responseSignal = undefined;
          await sleep(retryDelayMs * attempt);
          continue;
        }
      }
      if (!isRetryableStatus(response.status) || attempt === maxAttempts) {
        const phase =
          response.status === 401 || response.status === 403
            ? 'Doppler authentication'
            : 'Doppler response status';
        await response.body?.cancel().catch(() => undefined);
        throw dopplerResolutionRejected(phase, { binding, httpStatus: response.status });
      }
      await response.body?.cancel().catch(() => undefined);
      response = undefined;
      responseSignal = undefined;
      await sleep(retryDelayMs * attempt);
      continue;
    }
    if (response === undefined || raw === undefined)
      throw dopplerResolutionRejected('Doppler request start', { binding });
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw dopplerResolutionRejected('Doppler response format', { binding });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw dopplerResolutionRejected('Doppler response format', { binding });
    const record = parsed as Record<string, unknown>;
    const selected = new Map<string, Uint8Array>();
    try {
      for (const key of providerKeys) {
        const value = record[key];
        if (value === undefined) throw new DopplerSecretAbsentError(key);
        if (typeof value !== 'string')
          throw dopplerResolutionRejected('Doppler response format', { binding });
        selected.set(key, Buffer.from(value, 'utf8'));
      }
      return selected;
    } catch (error) {
      for (const value of selected.values()) value.fill(0);
      throw error;
    } finally {
      // Strings are immutable in JavaScript, so promptly drop every owned reference after copying
      // only approved values into zeroizable byte buffers.
      raw = '';
      for (const key of Object.keys(record)) delete record[key];
      parsed = undefined;
    }
  } finally {
    tokenBytes.fill(0);
  }
}

/** Resolve one named value from an already project-scoped Doppler config token. */
export async function resolveDopplerProjectSecret(options: {
  projectId: string;
  dopplerProject: string;
  dopplerConfig: string;
  token: Uint8Array;
  secretName: string;
  fetch?: DopplerFetch;
  /** See {@link DopplerDownloadOptions.signal}. */
  signal?: AbortSignal;
}): Promise<Uint8Array> {
  if (!DOPPLER_SECRET_NAME.test(options.secretName)) throw dopplerResolutionRejected();
  const values = await downloadDopplerSecrets(
    providerBindingRecordSchema.parse({
      id: 'project-settings',
      version: 1,
      projectId: options.projectId,
      provider: 'doppler',
      credentialRef: 'secretref:project-settings',
      dopplerProject: options.dopplerProject,
      dopplerConfig: options.dopplerConfig,
      state: 'active',
    }),
    [options.secretName],
    options.token,
    {
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  const value = values.get(options.secretName);
  // The download succeeded; the config simply holds no secret under this name.
  // That is the one failure here worth naming: the caller supplied the name, so
  // echoing it reveals nothing it did not already have — no provider key, no
  // binding id, no project or config name, no response body, no transport cause.
  // Collapsing it into the opaque message makes a plain typo indistinguishable
  // from a revoked token, and telling those two apart has cost hours.
  if (value === undefined) {
    throw new DopplerSecretResolutionError(
      `Doppler secret resolution failed: no secret named ${options.secretName} is available to this project`,
    );
  }
  return value;
}
