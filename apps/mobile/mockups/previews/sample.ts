import type {
  ManagedDevServer,
  PreviewItem,
  PublicPreviewShare,
  VerityClient,
} from '@verity/mobile';

import type { Previews } from '../../components/preview/usePreviews';

export const SHOP: PreviewItem = {
  key: 'shop',
  name: 'Shop',
  kind: 'website',
  startPage: '/',
  source: { type: 'server', serverId: 'shop' },
};
export const SHOP_API: PreviewItem = { ...SHOP, key: 'api', name: 'Shop API', kind: 'api' };

export const shopServer: ManagedDevServer = {
  id: 'shop',
  name: 'Shop',
  command: 'npm run dev',
  workdir: 'apps/shop',
  approved: false,
  allowOnce: true,
  accessSwitches: true,
  secretBindings: [],
  instance: {
    id: 'run',
    sessionId: 'session',
    state: 'running',
    desired: 'running',
    detail: null,
    url: 'http://verity.local:8104',
    sandboxPort: 41_000,
    awaitingApproval: false,
    localOn: true,
    restartToApply: false,
    startedAt: null,
  },
  elsewhere: [],
};
const expiry = new Date();
expiry.setHours(23, 59, 0, 0);
export const shopLink: PublicPreviewShare = {
  id: 'link',
  projectId: 'project',
  sessionId: 'session',
  devServerId: null,
  managedInstanceId: 'run',
  targetKind: 'dev-server',
  targetPort: 41_000,
  staticPath: null,
  state: 'active',
  publicOrigin: 'https://k7m2p9.preview.example.com',
  pin: '482913',
  expiresAt: expiry.toISOString(),
  createdAt: '',
  failure: null,
};

export const samplePreviews = (links: PublicPreviewShare[] = []): Previews => {
  const state = { shown: [], servers: [shopServer], links, localShares: [] };
  return {
    items: [SHOP, SHOP_API],
    state,
    loaded: true,
    publicSharing: 'available',
    refresh: () => Promise.resolve(state),
  };
};

/** Answers nothing the sample does not need. */
export const sampleClient = (servers: ManagedDevServer[]) =>
  ({
    listManagedDevServers: () => Promise.resolve(servers),
    listSessionLocalPreviewShares: () => Promise.resolve([]),
  }) as unknown as VerityClient;
