import type { VerityClient } from '@verity/mobile';

import { getServerProfile, type VerityServerProfile } from './serverProfile';
import { directRouteKnownReachable, testRemoteControlForUrl } from './remoteControlTransport';

/** A stop on the way from this phone to the server. */
export type HopId = 'phone' | 'relay' | 'server';
export type HopState = 'ok' | 'failed' | 'unknown';

export interface ConnectionCheck {
  /** ISO time the check finished. */
  at: string;
  ok: boolean;
  /** How the app reached the server, when it did. */
  route: 'direct' | 'relay' | null;
  /** The answer time of the server, when it answered. */
  latencyMs: number | null;
  /** Each stop on the way; empty when the server answered the usual way. */
  hops: { id: HopId; state: HopState }[];
  /**
   * A short technical reason for the support report, never shown as the
   * headline. Also kept when the server answered only through the relay, so
   * the failure of the usual way stays visible.
   */
  detail: string | null;
}

export interface ConnectionCheckDeps {
  now?: () => number;
  profile?: () => VerityServerProfile | null;
  /** Any HTTP answer from the relay proves this phone is online and the relay is up. */
  reachRelay?: (origin: string) => Promise<boolean>;
  testRelay?: (url: string) => Promise<{ ready: boolean; detail: string }>;
  directKnown?: (url: string) => boolean;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 8_000;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`No answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function reachRelayOrigin(origin: string): Promise<boolean> {
  try {
    await within(fetch(origin, { method: 'HEAD' }), 5_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * The reason travels in the support report, which may go to an AI provider.
 * Addresses and this installation's identifiers say nothing about the fault
 * and are left out.
 */
export function redactDetail(text: string, profile: VerityServerProfile | null): string {
  let redacted = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>()]+/gi, '<address>');
  // Addresses of hosts the profile does not know, e.g. "ECONNREFUSED 10.0.0.5:443".
  redacted = redacted
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<address>')
    .replace(
      /\[?(?:[0-9a-f]{0,4}:){1,7}:[0-9a-f:]*\]?(?::\d+)?|\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi,
      '<address>',
    )
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b/gi, '<address>');
  const secrets = [
    ...(profile?.endpoints ?? []).map((endpoint) => endpoint.url),
    profile?.activeUrl,
    profile?.remoteControl?.uplinkOrigin,
    profile?.remoteControl?.installationId,
    profile?.remoteControl?.installationHandle,
  ];
  for (const value of secrets) {
    if (value === undefined || value.length < 4) continue;
    // The value itself, and for an address its host with and without port.
    const forms = new Set([value]);
    const host = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (host !== undefined) {
      forms.add(host);
      forms.add(host.replace(/:\d+$/, ''));
    }
    for (const form of forms) {
      if (form.length < 4) continue;
      const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      redacted = redacted.replace(new RegExp(escaped, 'gi'), '<redacted>');
    }
  }
  return redacted;
}

let last: ConnectionCheck | null = null;
/** Bumped by every check, so a slow older one cannot replace a newer result. */
let sequence = 0;
const listeners = new Set<() => void>();

/** The last check this app ran, for the diagnostics page and the support report. */
export function lastConnectionCheck(): ConnectionCheck | null {
  return last;
}

export function subscribeConnectionCheck(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function remember(check: ConnectionCheck, run: number): ConnectionCheck {
  if (run !== sequence) return check;
  last = check;
  for (const listener of listeners) listener();
  return check;
}

/** Test seam: forget the last result. */
export function resetConnectionCheck(): void {
  last = null;
}

/**
 * Asks the server for its health the way every other request goes. Only when
 * that fails does it walk the way stop by stop, so the page can say where it
 * breaks: the phone, the Uplink relay, or the server itself. Runs on request
 * only; nothing polls.
 */
export async function runConnectionCheck(
  client: VerityClient,
  deps: ConnectionCheckDeps = {},
): Promise<ConnectionCheck> {
  const now = deps.now ?? Date.now;
  const profile = (deps.profile ?? getServerProfile)();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const relay = profile?.remoteControl;
  const started = now();
  const run = ++sequence;
  const done = (check: ConnectionCheck) => remember(check, run);
  let failure: string;
  try {
    await within(client.getHealth(), timeoutMs);
    const direct =
      profile === null || relay === undefined
        ? true
        : (deps.directKnown ?? directRouteKnownReachable)(profile.activeUrl);
    return done({
      at: new Date(now()).toISOString(),
      ok: true,
      route: direct ? 'direct' : 'relay',
      latencyMs: Math.max(0, Math.round(now() - started)),
      hops: [],
      detail: null,
    });
  } catch (error) {
    failure = redactDetail(error instanceof Error ? error.message : 'Health check failed', profile);
  }
  const at = () => new Date(now()).toISOString();
  if (profile === null || relay === undefined) {
    return done({
      at: at(),
      ok: false,
      route: null,
      latencyMs: null,
      hops: [{ id: 'server', state: 'failed' }],
      detail: failure,
    });
  }
  const relayUp = await (deps.reachRelay ?? reachRelayOrigin)(relay.uplinkOrigin);
  if (!relayUp) {
    return done({
      at: at(),
      ok: false,
      route: null,
      latencyMs: null,
      hops: [
        { id: 'phone', state: 'unknown' },
        { id: 'relay', state: 'failed' },
        { id: 'server', state: 'unknown' },
      ],
      detail: failure,
    });
  }
  let tunnel: { ready: boolean; detail: string };
  try {
    tunnel = await within(
      (deps.testRelay ?? testRemoteControlForUrl)(profile.activeUrl),
      timeoutMs,
    );
  } catch (error) {
    tunnel = { ready: false, detail: error instanceof Error ? error.message : 'relay test failed' };
  }
  tunnel = { ...tunnel, detail: redactDetail(tunnel.detail, profile) };
  return done({
    at: at(),
    ok: tunnel.ready,
    route: tunnel.ready ? 'relay' : null,
    latencyMs: null,
    hops: [
      { id: 'phone', state: 'ok' },
      { id: 'relay', state: 'ok' },
      { id: 'server', state: tunnel.ready ? 'ok' : 'failed' },
    ],
    detail: tunnel.ready ? failure : `${failure}; relay: ${tunnel.detail}`,
  });
}
