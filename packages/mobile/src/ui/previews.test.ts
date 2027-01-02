import { describe, expect, it } from 'vitest';
import type { LocalPreviewShare, ManagedDevServer, PublicPreviewShare } from '../api.js';
import type { ToolCall } from '../happy/message.js';
import type { SessionPreview } from '../previews-api.js';
import { previewItems, previewLink, previewLocalShare, shownPreviewView } from './previews.js';

const later = new Date(Date.now() + 3_600_000);
const shown = (patch: Partial<SessionPreview>): SessionPreview => ({
  id: 'p1',
  name: 'Shop',
  kind: 'website',
  path: null,
  serverId: null,
  startPage: '/',
  updatedAt: '',
  ...patch,
});
const server = (id: string): ManagedDevServer =>
  ({ id, name: id, instance: { id: `${id}-run`, sessionId: 's1' } }) as ManagedDevServer;
const link = (patch: Partial<PublicPreviewShare>): PublicPreviewShare =>
  ({
    id: 'link',
    sessionId: 's1',
    devServerId: null,
    targetKind: 'dev-server',
    staticPath: null,
    state: 'active',
    expiresAt: later.toISOString(),
    ...patch,
  }) as PublicPreviewShare;
const local = (patch: Partial<LocalPreviewShare>): LocalPreviewShare =>
  ({
    id: 'l',
    staticPath: null,
    targetPort: null,
    expiresAt: later,
    ...patch,
  }) as LocalPreviewShare;
const base = {
  sessionId: 's1',
  shown: [] as SessionPreview[] | null,
  servers: [] as ManagedDevServer[],
  detected: [],
  links: [] as PublicPreviewShare[],
  localShares: [] as LocalPreviewShare[],
};

describe('previews of a session', () => {
  it('lists what the agent showed, and neither helpers nor what it forgot', () => {
    const items = previewItems({
      ...base,
      shown: [
        shown({ serverId: 'shop' }),
        shown({ id: 'p2', name: 'API', kind: 'helper', serverId: 'api' }),
        shown({ id: 'p3', name: 'Report', kind: 'page', path: 'out/report.html' }),
      ],
      servers: [server('shop'), server('api'), server('forgotten')],
    });
    expect(items.map((item) => item.name)).toEqual(['Shop', 'Report']);
  });

  it('always lists what a live link still opens, so it can be stopped', () => {
    const items = previewItems({
      ...base,
      servers: [server('old')],
      links: [
        link({ managedInstanceId: 'old-run' }),
        link({ targetKind: 'static-folder', staticPath: 'dist' }),
        link({ targetKind: 'static-folder', staticPath: 'gone', state: 'revoked' }),
        link({ targetKind: 'static-folder', staticPath: 'theirs', sessionId: 's2' }),
      ],
    });
    expect(items.map((item) => item.name)).toEqual(['old', 'dist']);
  });

  it('falls back to everything Verity finds on a Server without reports', () => {
    const items = previewItems({
      ...base,
      shown: null,
      servers: [server('shop')],
      detected: [
        { port: 41_000, name: 'vite', managedInstanceId: 'shop-run' },
        { port: 3000, name: 'storybook', scope: 'session' },
        { port: 9000, name: 'elsewhere', scope: 'project' },
      ] as never,
      localShares: [local({ staticPath: 'dist' })],
    });
    expect(items.map((item) => item.name)).toEqual(['shop', 'storybook', 'dist']);
  });

  it('matches a link and an address to their preview only', () => {
    const [page, folder, shop] = previewItems({
      ...base,
      shown: [
        shown({ id: 'a', kind: 'page', path: 'out/a.html' }),
        shown({ id: 'b', kind: 'folder', path: 'out' }),
        shown({ id: 'c', serverId: 'shop' }),
      ],
    });
    const links = [
      link({ id: 'page', targetKind: 'static-folder', staticPath: 'out/a.html' }),
      link({ id: 'folder', targetKind: 'static-folder', staticPath: 'out' }),
      link({ id: 'shop', managedInstanceId: 'shop-run' }),
    ];
    expect(previewLink('s1', page!, links, [])?.id).toBe('page');
    expect(previewLink('s1', folder!, links, [])?.id).toBe('folder');
    expect(previewLink('s1', shop!, links, [server('shop')])?.id).toBe('shop');
    expect(previewLink('s1', shop!, links, [server('other')])).toBeUndefined();
    // Two sessions of a project often show the same path, such as `dist`.
    expect(previewLink('s2', folder!, links, [])).toBeUndefined();
    expect(previewLocalShare(folder!, [local({ staticPath: 'out' })])).toBeDefined();
    expect(previewLocalShare(page!, [local({ staticPath: 'out' })])).toBeUndefined();
  });
});

describe('the card in the chat', () => {
  const call = (name: string, result: unknown): ToolCall =>
    ({ name, state: 'completed', result }) as ToolCall;
  const result = { shown: true, preview: { id: 'p1', name: 'Shop', kind: 'website' } };

  it.each([
    'verity_show_preview',
    'mcp__verity__verity_preview_show',
    'verity_verity_preview_show',
  ])('reads the report of %s', (name) => {
    const text = [{ type: 'text', text: JSON.stringify(result) }];
    expect(shownPreviewView(call(name, text))).toEqual(result.preview);
  });

  it('draws nothing for a helper, a refusal or another tool', () => {
    expect(shownPreviewView(call('verity_preview_show', { helper: true }))).toBeUndefined();
    expect(
      shownPreviewView(call('verity_preview_show', { isError: true, ...result })),
    ).toBeUndefined();
    expect(shownPreviewView(call('verity_mockups_present', result))).toBeUndefined();
    expect(
      shownPreviewView(
        call('verity_preview_show', {
          shown: true,
          preview: { ...result.preview, kind: 'toString' },
        }),
      ),
    ).toBeUndefined();
  });
});
