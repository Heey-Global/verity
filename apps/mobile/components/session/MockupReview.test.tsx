import { getNativeHost } from '../../__tests__/support/nativeHosts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
let mockSource: { uri: string } | undefined;
let mockDownloadFailed = false;
const mockUrgent: boolean[] = [];
jest.mock('../../hooks/useAttachmentImageSource', () => ({
  // A real source by default, so the full-size viewer (which needs one) renders.
  useAttachmentImageSource: (
    _attachment: unknown,
    options: { onError?: () => void; urgent?: boolean } = {},
  ) => {
    mockUrgent.push(options.urgent === true);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => {
      if (mockDownloadFailed) options.onError?.();
    }, []);
    return mockSource;
  },
}));

jest.mock('./HtmlMockupPreview', () => ({ HtmlMockupPreview: () => null }));

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ScrollView, View } from 'react-native';
import type { MockupReviewScreen } from '@verity/mobile';
import { MockupReviewSheet } from './MockupReview';

const home: MockupReviewScreen = {
  name: 'Home',
  attachment: 'a'.repeat(64),
  mediaType: 'image/png',
  width: 390,
  height: 844,
  verdict: 'open',
};
const props = {
  sessionId: 'session',
  visible: true,
  screens: [home],
  title: 'Review flow',
  initialScreen: undefined,
  deciding: false,
  error: undefined,
  onDecide: jest.fn(async () => true),
  onComplete: jest.fn(async () => undefined),
  onImplement: jest.fn(async () => undefined),
  onClose: jest.fn(),
};

/** The More menu opens at its button; the test renderer has no layout to measure. */
function measuredMenus() {
  return jest
    .spyOn(require('react-native').View.prototype, 'measureInWindow')
    .mockImplementation(function (this: unknown, callback: unknown) {
      (callback as (x: number, y: number, w: number, h: number) => void)(300, 700, 40, 40);
    });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSource = { uri: 'https://verity.test/attachments/a' };
  mockDownloadFailed = false;
  mockUrgent.length = 0;
});

it('marks the current screen and takes the mark back on a second tap', async () => {
  const view = await render(<MockupReviewSheet {...props} />);
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Approve' })));
  expect(props.onDecide).toHaveBeenLastCalledWith('Home', { verdict: 'approved' });
  await view.rerender(
    <MockupReviewSheet {...props} screens={[{ ...home, verdict: 'approved' }]} />,
  );
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Approved' })));
  expect(props.onDecide).toHaveBeenLastCalledWith('Home', { verdict: 'open' });
});

it('switches a screen from approved to discarded in one tap', async () => {
  await render(<MockupReviewSheet {...props} screens={[{ ...home, verdict: 'approved' }]} />);
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Discard' })));
  expect(props.onDecide).toHaveBeenLastCalledWith('Home', { verdict: 'discarded' });
});

it('shows the mark on the screen and offers nothing to send', async () => {
  await render(<MockupReviewSheet {...props} screens={[{ ...home, verdict: 'discarded' }]} />);
  expect(screen.getByRole('button', { name: 'Discarded' })).toBeTruthy();
  expect(screen.getByLabelText('Discarded, needs attention')).toBeTruthy();
  // Comments go into the chat; a field or send action here would split the conversation.
  expect(screen.queryByRole('button', { name: /comment|send/i })).toBeNull();
});

it('locks both marks while one is being saved', async () => {
  await render(<MockupReviewSheet {...props} deciding />);
  await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Discard' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Implement plan' }));
  await fireEvent.press(screen.getByRole('button', { name: 'More review actions' }));
  expect(props.onDecide).not.toHaveBeenCalled();
  expect(props.onImplement).not.toHaveBeenCalled();
  expect(screen.queryByText('End review without building')).toBeNull();
});

it('starts the build from "Implement plan", apart from marks and closing', async () => {
  // The review is where the code begins: the plan card only had the mockups built.
  await render(<MockupReviewSheet {...props} />);
  await act(
    async () => await fireEvent.press(screen.getByRole('button', { name: 'Implement plan' })),
  );
  expect(props.onImplement).toHaveBeenCalledTimes(1);
  expect(props.onComplete).not.toHaveBeenCalled();
  expect(props.onDecide).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});

it('ends a review without building only from the More menu', async () => {
  const measure = measuredMenus();
  await render(<MockupReviewSheet {...props} />);
  // Next to "Implement plan", a second visible ending would invite the wrong tap.
  expect(screen.queryByText('End review without building')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'More review actions' }));
  await act(
    async () => await fireEvent.press(await screen.findByText('End review without building')),
  );
  expect(props.onComplete).toHaveBeenCalledTimes(1);
  expect(props.onImplement).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
  measure.mockRestore();
});

it('offers only "End review" for a round that belongs to no plan', async () => {
  await render(<MockupReviewSheet {...props} onImplement={undefined} />);
  // A later round in the session must not invite starting a plan that already ran.
  expect(screen.queryByRole('button', { name: 'Implement plan' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'More review actions' })).toBeNull();
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'End review' })));
  expect(props.onComplete).toHaveBeenCalledTimes(1);
});

it("shows the round's tally beside the page dots", async () => {
  await render(
    <MockupReviewSheet
      {...props}
      screens={[
        { ...home, verdict: 'approved' },
        { ...home, name: 'Spec', attachment: 'b'.repeat(64), verdict: 'discarded' },
      ]}
    />,
  );
  expect(screen.getByText('1 approved · 1 discarded')).toBeTruthy();
});

const spec: MockupReviewScreen = { ...home, name: 'Spec', attachment: 'b'.repeat(64) };

async function setPageWidth() {
  await fireEvent(getNativeHost(screen, 'RCTScrollView'), 'layout', {
    nativeEvent: { layout: { width: 390, height: 600, x: 0, y: 0 } },
  });
}

async function swipeTo(index: number) {
  await fireEvent(getNativeHost(screen, 'RCTScrollView'), 'momentumScrollEnd', {
    nativeEvent: { contentOffset: { x: index * 390, y: 0 } },
  });
}

it('submits the verdict for the screen reached by paging', async () => {
  await render(<MockupReviewSheet {...props} screens={[home, spec]} />);
  await setPageWidth();
  await swipeTo(1);
  expect(screen.getByText('Review flow · 2 of 2')).toBeTruthy();
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Approve' })));
  expect(props.onDecide).toHaveBeenCalledWith('Spec', { verdict: 'approved' });
});

it('aligns the opening image with the screen selected from the gallery', async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
  try {
    await render(<MockupReviewSheet {...props} screens={[home, spec]} initialScreen="Spec" />);
    await setPageWidth();
    expect(scrollTo).toHaveBeenLastCalledWith({ x: 390, animated: false });
    expect(screen.getByText('Review flow · 2 of 2')).toBeTruthy();
    await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Approve' })));
    expect(props.onDecide).toHaveBeenCalledWith('Spec', { verdict: 'approved' });
  } finally {
    scrollTo.mockRestore();
  }
});

it('realigns a retained pager with its verdict target after closing and reopening', async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo');
  try {
    const view = await render(<MockupReviewSheet {...props} screens={[home, spec]} />);
    await setPageWidth();
    await swipeTo(1);
    await view.rerender(<MockupReviewSheet {...props} screens={[home, spec]} visible={false} />);
    scrollTo.mockClear();
    await view.rerender(<MockupReviewSheet {...props} screens={[home, spec]} />);
    expect(screen.getByText('Review flow · 1 of 2')).toBeTruthy();
    expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: false });
    await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Approve' })));
    expect(props.onDecide).toHaveBeenCalledWith('Home', { verdict: 'approved' });
  } finally {
    scrollTo.mockRestore();
  }
});

it('opens a revised round at its first screen when the host keys it by revision', async () => {
  // Rendering a keyed fixture alone stays green if the real host loses its key.
  const host = readFileSync(join(__dirname, '../../app/session/[id].tsx'), 'utf8');
  const keyedByRevision = /<MockupReviewSheet\s+key=\{mockupReview\?\.revision\}/.test(host);
  const view = await render(
    <View>
      <MockupReviewSheet key={keyedByRevision ? 1 : undefined} {...props} screens={[home, spec]} />
    </View>,
  );
  await setPageWidth();
  await swipeTo(1);
  expect(screen.getByText('Review flow · 2 of 2')).toBeTruthy();
  await view.rerender(
    <View>
      <MockupReviewSheet key={keyedByRevision ? 2 : undefined} {...props} screens={[spec, home]} />
    </View>,
  );
  // A kept position would mark a screen of the new round the user has not seen.
  expect(screen.getByText('Review flow · 1 of 2')).toBeTruthy();
});

it('enlarges the tapped screen in the full-screen viewer and closes it again', async () => {
  await render(<MockupReviewSheet {...props} />);
  expect(screen.queryByLabelText('Close image')).toBeNull();

  await fireEvent.press(screen.getByLabelText('Enlarge Home'));
  expect(screen.getByLabelText('Close image')).toBeTruthy();
  // Enlarging is only for looking: it marks nothing and leaves the review open.
  expect(props.onDecide).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByLabelText('Close image'));
  expect(screen.queryByLabelText('Close image')).toBeNull();
});

it('does not bring back an enlarged screen when the review is reopened', async () => {
  const view = await render(<MockupReviewSheet {...props} />);
  await fireEvent.press(screen.getByLabelText('Enlarge Home'));
  await view.rerender(<MockupReviewSheet {...props} visible={false} />);
  await view.rerender(<MockupReviewSheet {...props} />);
  expect(screen.queryByLabelText('Close image')).toBeNull();
});

it('does not enlarge a screen whose image has no source yet', async () => {
  // A tap that opened nothing would otherwise pop the viewer up once it loads.
  mockSource = undefined;
  await render(<MockupReviewSheet {...props} />);
  await fireEvent.press(screen.getByLabelText('Enlarge Home'));
  expect(screen.queryByLabelText('Close image')).toBeNull();
});

it('shows a spinner on the stage until the screen has loaded', async () => {
  // A dark empty frame while the download runs reads as a broken review.
  mockSource = undefined;
  const view = await render(<MockupReviewSheet {...props} />);
  expect(screen.getByLabelText('Loading Home')).toBeTruthy();
  mockSource = { uri: 'https://verity.test/attachments/a' };
  await view.rerender(<MockupReviewSheet {...props} />);
  expect(screen.getByLabelText('Loading Home')).toBeTruthy();
  await fireEvent(screen.getByLabelText('Home mockup'), 'load', {
    nativeEvent: { source: { width: 390, height: 844 } },
  });
  expect(screen.queryByLabelText('Loading Home')).toBeNull();
});

it('says so when a screen cannot be downloaded instead of spinning forever', async () => {
  mockSource = undefined;
  mockDownloadFailed = true;
  await render(<MockupReviewSheet {...props} />);
  expect(screen.getByText('Could not load this screen')).toBeTruthy();
  expect(screen.queryByLabelText('Loading Home')).toBeNull();
});

it('loads the screen the review opens at ahead of the rest of the round', async () => {
  // The other screens download too, but the one in view must not queue behind them.
  const settings = { ...home, name: 'Settings', attachment: 'b'.repeat(64) };
  await render(
    <MockupReviewSheet {...props} screens={[home, settings]} initialScreen="Settings" />,
  );
  expect(mockUrgent.slice(-2)).toEqual([false, true]);
});
