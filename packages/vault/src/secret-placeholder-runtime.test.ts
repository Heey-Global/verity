import { describe, expect, it, vi } from 'vitest';

import type {
  PlaceholderGateway,
  PlaceholderGatewayOptions,
} from './secret-placeholder-gateway.js';
import { createPlaceholderGatewayController } from './secret-placeholder-runtime.js';

const TLS = { ca: 'ca', cert: 'cert', key: 'key' };
const CA = { ca: { cert: 'ca-1', key: 'key-1' } };
const PEER = 'ab'.repeat(32);

function setup({ port }: { port: number | undefined } = { port: 9445 }) {
  const started: PlaceholderGatewayOptions[] = [];
  const gateway = {
    port: 9445,
    acceptTunnel: vi.fn(),
    reloadTls: vi.fn(),
    close: vi.fn(async () => undefined),
  };
  const issued: string[] = [];
  const controller = createPlaceholderGatewayController({
    port,
    start: async (options) => {
      started.push(options);
      return gateway satisfies PlaceholderGateway;
    },
    createIssuer: (ca) => async (host) => {
      issued.push(`${ca.cert}:${host}`);
      return { cert: ca.cert, key: ca.key };
    },
  });
  return { controller, started, gateway, issued };
}

describe('placeholder gateway controller', () => {
  // `status` must not promise placeholders before a sandbox can exchange them.
  it('offers no registry until a CA is configured', async () => {
    const { controller, started } = setup();
    expect(controller.registry()).toBeUndefined();
    await controller.configure(undefined, TLS);
    expect(started).toHaveLength(0);
    expect(controller.status()).toEqual({ placeholderReady: false });
    await controller.configure(CA, TLS);
    expect(controller.registry()).toBeDefined();
    expect(controller.status()).toEqual({ placeholderReady: true, placeholderPort: 9445 });
    await controller.close();
  });

  it('never starts without a port', async () => {
    const { controller, started } = setup({ port: undefined });
    await controller.configure(CA, TLS);
    expect(started).toHaveLength(0);
    expect(controller.registry()).toBeUndefined();
    await controller.close();
  });

  it('reloads TLS for the same CA and restarts, ending placeholders, for a new one', async () => {
    const { controller, started, gateway, issued } = setup();
    await controller.configure(CA, TLS);
    await controller.configure(CA, { ...TLS, cert: 'next' });
    expect(started).toHaveLength(1);
    expect(gateway.reloadTls).toHaveBeenCalledWith({ ...TLS, cert: 'next' });
    const before = controller.registry()!;
    const { placeholder } = before.issue(
      {
        purpose: 'cli',
        projectId: 'project-1',
        peerFingerprint: PEER,
        destinations: ['api.example.com'],
        ttlSeconds: 60,
      },
      Buffer.from('value-123'),
    );
    await controller.configure({ ca: { cert: 'ca-2', key: 'key-2' } }, TLS);
    expect(gateway.close).toHaveBeenCalledOnce();
    expect(started).toHaveLength(2);
    expect(before.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
    await started[1]!.issueLeaf('api.example.com');
    expect(issued).toEqual(['ca-2:api.example.com']);
    await controller.close();
  });

  it('ends every placeholder when the section is withdrawn', async () => {
    const { controller, gateway } = setup();
    await controller.configure(CA, TLS);
    const registry = controller.registry()!;
    const { placeholder } = registry.issue(
      {
        purpose: 'dev-server',
        projectId: 'project-1',
        peerFingerprint: PEER,
        destinations: ['api.example.com'],
        ttlSeconds: 60,
      },
      Buffer.from('value'),
    );
    await controller.configure(undefined, TLS);
    expect(gateway.close).toHaveBeenCalledOnce();
    expect(controller.registry()).toBeUndefined();
    expect(registry.exchange(PEER, 'api.example.com', placeholder)).toBeUndefined();
    await controller.close();
  });

  // Doppler can take a while; a gateway stopped meanwhile must not gain a placeholder,
  // nor hand an old one to the gateway that starts next.
  it('refuses an issue that finishes after the gateway stopped', async () => {
    const { controller } = setup();
    await controller.configure(CA, TLS);
    const resolving = controller.registry()!;
    await controller.configure(undefined, TLS);
    const request = {
      purpose: 'cli' as const,
      projectId: 'project-1',
      peerFingerprint: PEER,
      destinations: ['api.example.com'],
      ttlSeconds: 60,
    };
    expect(() => resolving.issue(request, Buffer.from('value'))).toThrow('stopped');
    await controller.configure(CA, TLS);
    expect(controller.registry()).not.toBe(resolving);
    await controller.close();
  });

  it('closes a gateway whose start was still pending', async () => {
    let release: () => void = () => undefined;
    const gateway = {
      port: 9445,
      acceptTunnel: vi.fn(),
      reloadTls: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    const controller = createPlaceholderGatewayController({
      port: 9445,
      start: () =>
        new Promise<PlaceholderGateway>((resolve) => {
          release = () => resolve(gateway);
        }),
      createIssuer: () => async () => ({ cert: 'c', key: 'k' }),
    });
    const configured = controller.configure(CA, TLS);
    const closed = controller.close();
    await Promise.resolve();
    release();
    await Promise.all([configured, closed]);
    expect(gateway.close).toHaveBeenCalledOnce();
    expect(controller.registry()).toBeUndefined();
  });

  it('stays closed after close', async () => {
    const { controller, started } = setup();
    await controller.close();
    await controller.configure(CA, TLS);
    expect(started).toHaveLength(0);
    expect(controller.registry()).toBeUndefined();
  });

  it('rotates the egress TLS even when the new CA cannot be used', async () => {
    const gateway = {
      port: 9445,
      acceptTunnel: vi.fn(),
      reloadTls: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    const controller = createPlaceholderGatewayController({
      port: 9445,
      start: async () => gateway,
      createIssuer: (ca) => {
        if (ca.cert === 'bad') throw new Error('unusable CA');
        return async () => ({ cert: 'c', key: 'k' });
      },
    });
    await controller.configure(CA, TLS);
    await expect(
      controller.configure({ ca: { cert: 'bad', key: 'k' } }, { ...TLS, cert: 'rotated' }),
    ).rejects.toThrow('unusable CA');
    expect(gateway.reloadTls).toHaveBeenCalledWith({ ...TLS, cert: 'rotated' });
    // The replaced CA signs nothing more: the gateway stops and reports so.
    expect(gateway.close).toHaveBeenCalledOnce();
    expect(controller.status()).toEqual({ placeholderReady: false });
    await controller.close();
  });
});
