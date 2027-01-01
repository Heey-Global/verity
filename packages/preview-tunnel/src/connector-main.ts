import { PreviewConnector, supervisePreviewConnector } from './index.js';
import { startOfflinePreviewServer } from './offline-server.js';
import { startStaticPreviewServer } from './static-server.js';

const maxBodyBytes = optionalPositiveInteger('VERITY_PREVIEW_MAX_BODY_BYTES');
const requestTimeoutMs = optionalPositiveInteger('VERITY_PREVIEW_REQUEST_TIMEOUT_MS');
const staticRoot = process.env.VERITY_PREVIEW_STATIC_ROOT?.trim();
const offlineServer =
  process.env.VERITY_PREVIEW_OFFLINE === '1'
    ? await startOfflinePreviewServer(offlineWake())
    : undefined;
const staticServer = staticRoot
  ? await startStaticPreviewServer(staticRoot, required('VERITY_PREVIEW_STATIC_PATH'))
  : undefined;
const connector = new PreviewConnector({
  shareId: process.env.VERITY_PREVIEW_SHARE_ID?.trim() || 'unknown',
  onRequest: (entry) =>
    process.stdout.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`),
  accessMode: process.env.VERITY_PREVIEW_ACCESS_MODE === 'local-open' ? 'local-open' : 'pin',
  edgeUrl: required('VERITY_PREVIEW_EDGE_URL'),
  connectorToken: required('VERITY_PREVIEW_CONNECTOR_TOKEN'),
  targetOrigin:
    offlineServer?.origin ?? staticServer?.origin ?? required('VERITY_PREVIEW_TARGET_ORIGIN'),
  ...(maxBodyBytes === undefined ? {} : { maxBodyBytes }),
  ...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }),
  onDiagnostic: (diagnostic) =>
    process.stderr.write(
      `${JSON.stringify({ timestamp: new Date().toISOString(), ...diagnostic })}\n`,
    ),
});

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopping = true;
    connector.close();
    void staticServer?.close();
    void offlineServer?.close();
  });
}

await supervisePreviewConnector(connector, {
  stopping: () => stopping,
  established: () => process.stdout.write('preview connector established\n'),
  disconnected: () => process.stderr.write('preview connector disconnected; reconnecting\n'),
});

/** Where a visit to a stopped preview asks Verity to start it; absent from older Servers. */
function offlineWake(): { url: string; token: string } | undefined {
  const url = process.env.VERITY_PREVIEW_WAKE_URL?.trim();
  return url ? { url, token: required('VERITY_PREVIEW_CONNECTOR_TOKEN') } : undefined;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function optionalPositiveInteger(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive integer`);
  return value;
}
