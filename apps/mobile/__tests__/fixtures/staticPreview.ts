import type { PublicPreviewShare, SessionDevServer, VerityClient } from '@verity/mobile';

export const vite: SessionDevServer = {
  port: 5173,
  reachable: true,
  pid: 40,
  name: 'Vite',
  command: 'node node_modules/.bin/vite --host 0.0.0.0',
  workdir: 'web',
};

export const portShare = (overrides: Partial<PublicPreviewShare> = {}) =>
  ({
    id: 'port-share',
    sessionId: 'session-one',
    targetKind: 'dev-server',
    devServerId: null,
    targetPort: 5173,
    staticPath: null,
    state: 'active',
    publicOrigin: 'https://vite.example',
    pin: '123456',
    expiresAt: '2030-01-01T01:00:00Z',
    ...overrides,
  }) as PublicPreviewShare;

export const folderShare = (overrides: Partial<PublicPreviewShare> = {}) =>
  ({
    id: 'folder-share',
    sessionId: 'session-one',
    targetKind: 'static-folder',
    devServerId: null,
    targetPort: null,
    staticPath: 'dist',
    state: 'active',
    publicOrigin: 'https://dist.example',
    pin: '654321',
    expiresAt: '2030-01-01T01:00:00Z',
    ...overrides,
  }) as PublicPreviewShare;

export const localShare = {
  id: 'local-one',
  url: 'http://server:8100/',
  projectId: 'project-one',
  sessionId: 'session-one',
  targetPort: 5173,
  staticPath: null,
  expiresAt: new Date('2030-01-01T00:00:00Z'),
};

export function makeClient(overrides: Partial<VerityClient> = {}) {
  return {
    getPreviewCapabilities: jest.fn(async () => ({ publicSharing: 'available' })),
    listSessionLocalPreviewShares: jest.fn(async () => []),
    listSessionStaticPreviewEntries: jest.fn(async () => ({
      directories: ['dist', 'docs'],
      files: ['index.html'],
    })),
    listPublicPreviewShares: jest.fn(async () => []),
    listSessionDevServers: jest.fn(async () => [vite]),
    ...overrides,
  } as unknown as VerityClient;
}
