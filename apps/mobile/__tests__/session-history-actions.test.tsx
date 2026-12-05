import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import ts from 'typescript';

// Exercise the screen's actual action wiring without opening unrelated live resources.
const source = readFileSync(join(__dirname, '../app/session/[id].tsx'), 'utf8');
const start = source.indexOf('      {historyError && !hidesHistoryError ?');
const end = source.indexOf('      {streamError && !hidesStreamError ?', start);
if (start < 0 || end < 0) throw new Error('session history actions moved; update the markers');
const compiled = ts.transpileModule(`const element = <>${source.slice(start, end).trim()}</>;`, {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;
const build = new Function(
  'React',
  'SessionBanner',
  'Button',
  'props',
  `
  const { historyError, hidesHistoryError, loadingHistory, loadingOlder, loaded, loadOlder, retryHistory } = props;
  ${compiled}
  return element;
`,
);
const props = () => ({
  historyError: undefined as string | undefined,
  hidesHistoryError: false,
  loadingHistory: false,
  loadingOlder: false,
  loaded: false,
  loadOlder: jest.fn(),
  retryHistory: jest.fn(),
  hasOlder: false,
  olderLoadNeedsContinuation: false,
});
async function renderActions(input: ReturnType<typeof props>) {
  return await render(
    build(
      React,
      ({ text }: { text: string }) => <Text>{text}</Text>,
      ({ label, onPress, loading }: { label: string; onPress: () => void; loading: boolean }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          disabled={loading}
          onPress={onPress}
        >
          <Text>{label}</Text>
        </Pressable>
      ),
      input,
    ),
  );
}
it.each([false, true])(
  'retries the missing history without discarding loaded pages (%s)',
  async (loaded) => {
    const input = { ...props(), loaded, historyError: 'History loading timed out. Retry.' };
    const view = await renderActions(input);
    expect(view.getByText(input.historyError)).toBeTruthy();
    await fireEvent.press(view.getByRole('button', { name: 'Retry history' }));
    expect(loaded ? input.loadOlder : input.retryHistory).toHaveBeenCalledTimes(1);
    expect(loaded ? input.retryHistory : input.loadOlder).not.toHaveBeenCalled();
  },
);
// During a server update the header's connection bar is the one notice; a
// second "Retry history" under it would only repeat the same 503.
it('leaves a connection failure to the connection bar', async () => {
  const input = { ...props(), historyError: 'server maintenance', hidesHistoryError: true };
  // Neither the raw 503 text nor a retry button.
  const rendered = JSON.stringify((await renderActions(input)).toJSON());
  expect(rendered).not.toContain('server maintenance');
  expect(rendered).not.toContain('Retry history');
});
// Older pages load as the user scrolls up. A manual button for it crowded the
// transcript and, while shown, also switched scroll paging off.
it('offers no manual control for loading earlier history', () => {
  // `source` is the whole session screen, not the extracted actions snippet.
  expect(source).toContain('function SessionScreen');
  expect(source).not.toContain('Load earlier history');
  expect(source).not.toMatch(/olderLoadNeedsContinuation/u);
  // With no visible message there is nothing to scroll, so paging must continue
  // by itself; otherwise the history behind an empty tail is unreachable. It
  // must also stop when a fetch did not move the cursor, or it never ends.
  const walk = source.slice(source.indexOf('const showsNoMessages'));
  expect(walk).toMatch(/void loadOlder\(\)/u);
  expect(
    walk.indexOf('emptyPagingCursorRef.current === (oldestHistorySeq ?? null)'),
  ).toBeGreaterThan(-1);
  expect(walk.indexOf('pendingUserJump !== null')).toBeLessThan(walk.indexOf('void loadOlder()'));
});
