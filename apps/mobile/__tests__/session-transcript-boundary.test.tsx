import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderHook } from '@testing-library/react-native';
import ts from 'typescript';

// Exercise the production list element and its dependencies without starting a
// live session. Fresh list props silently defeat FlashList's own memo boundary.
const source = readFileSync(join(__dirname, '../app/session/[id].tsx'), 'utf8');
const start = source.indexOf('  const transcriptList =');
const end = source.indexOf('  const waiting = session.pendingPermission;', start);
if (start < 0 || end < 0) throw new Error('session transcript moved; update the markers');
const expression = source.slice(start, end);
const compiled = ts.transpileModule(expression, {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;
const noop = () => undefined;
const inputs = {
  switchTiming: undefined,
  sessionId: 'a',
  setLoadedListSessionId: jest.fn(),
  markInitialListLoad: jest.fn(),
  listRef: { current: null },
  data: [],
  rowKey: noop,
  renderItem: noop,
  getItemType: noop,
  embedded: true,
  insets: { left: 0, right: 0 },
  theme: { spacing: { lg: 12 }, colors: { textMuted: '#888' } },
  onListScroll: noop,
  onListContentSizeChange: noop,
  clearSearchHighlightAfterTouch: noop,
  onListScrollBeginDrag: noop,
  onListMomentumScrollBegin: noop,
  onListScrollEndDrag: noop,
  onListMomentumScrollEnd: noop,
  onViewableItemsChanged: noop,
  viewabilityConfig: {},
  loadingOlder: false,
  maintainVisibleContentPosition: {},
};
const build = new Function(
  'React',
  'useMemo',
  'FlashList',
  'Platform',
  'TranscriptScrollView',
  'View',
  'ActivityIndicator',
  'styles',
  'Requests',
  'props',
  `const {${Object.keys(inputs).join(',')}} = props; ${compiled}; return transcriptList;`,
);
function useList(props: typeof inputs, platform: string) {
  return build(
    React,
    React.useMemo,
    'FlashList',
    { OS: platform },
    'TranscriptScrollView',
    'View',
    'ActivityIndicator',
    {},
    { TranscriptRequestTail: 'TranscriptRequestTail' },
    props,
  ) as React.ReactElement<Record<string, unknown>>;
}

it.each(['web', 'ios', 'android'])(
  'retains list props during composer or auxiliary updates while accepting streaming and scroll changes on %s',
  async (platform) => {
    const hook = await renderHook(
      ({ draft, ...props }: typeof inputs & { draft: string }) => {
        void draft;
        return useList(props, platform);
      },
      { initialProps: { ...inputs, draft: '' } },
    );
    const first = hook.result.current;
    expect(first.props.renderScrollComponent).toBe(
      platform === 'web' ? 'TranscriptScrollView' : undefined,
    );
    await hook.rerender({ ...inputs, draft: 'typing' });
    expect(hook.result.current).toBe(first);
    const data = [{}] as typeof inputs.data;
    await hook.rerender({ ...inputs, data, draft: 'typing' });
    expect(hook.result.current).not.toBe(first);
    expect(hook.result.current.props.data).toBe(data);
    const scroll = jest.fn();
    await hook.rerender({
      ...inputs,
      data,
      onListScroll: scroll,
      loadingOlder: true,
      draft: 'typing',
    });
    expect(hook.result.current.props.onScroll).toBe(scroll);
    await hook.rerender({ ...inputs, sessionId: 'b', draft: '' });
    (hook.result.current.props.onLoad as () => void)();
    expect(inputs.setLoadedListSessionId).toHaveBeenLastCalledWith('b');
  },
);

it('keeps explicit model and automation access independent of deferred admission', () => {
  // Explicit selection must load even before deferred background work is admitted.
  expect(source).toContain('useModels(client, enginePickerOpen, projectId)');
  expect(source).toMatch(/onEnginePress=\{\(\) => setEnginePickerOpen\(true\)\}/);
  expect(source).toMatch(/setAutomationSheetOpen\(true\);\s*void loadAutomation\(\)/);
  expect(source).toContain('enabled: optionalWorkReady || staticPreviewOpen');
});
