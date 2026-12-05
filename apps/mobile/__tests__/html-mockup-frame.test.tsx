import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { MockupScreenView } from '@verity/mobile';

jest.mock('../hooks/useAttachmentImageSource', () => ({
  useAttachmentImageSource: () => ({ uri: 'https://verity.test/a' }),
}));

jest.mock('../components/session/HtmlMockupPreview', () => ({
  HtmlMockupPreview: ({ attachment, interactive }: { attachment: string; interactive?: boolean }) =>
    require('react').createElement(require('react-native').View, {
      testID: `${interactive === false ? 'still' : 'live'}:${attachment}`,
    }),
}));

import { fitScale, fixedHtmlViewport } from '../components/session/HtmlMockupFrame';
import { MockupPager, MockupReviewSheet } from '../components/session/MockupReview';

const phone = (name: string): MockupScreenView => ({
  name,
  attachment: `${name.toLowerCase()}-html`,
  mediaType: 'text/html',
  width: 393,
  height: 852,
  verdict: 'open',
});

const sheet = {
  sessionId: 's1',
  visible: true,
  title: 'Mockups',
  initialScreen: undefined,
  deciding: false,
  error: undefined,
  onDecide: jest.fn(async () => true),
  onComplete: jest.fn(async () => undefined),
  onClose: jest.fn(),
};

beforeEach(() => jest.clearAllMocks());

/** Lay out every measured view at the given size, as the native side would. */
async function layOut(view: Awaited<ReturnType<typeof render>>, width: number, height: number) {
  for (const node of view.container.queryAll((node) => typeof node.props.onLayout === 'function')) {
    if (typeof node.props.onLayout === 'function')
      await act(() => node.props.onLayout({ nativeEvent: { layout: { width, height } } }));
  }
}

it('fits a screen into its room without cropping or enlarging it', () => {
  expect(fitScale({ width: 393, height: 852 }, { width: 393, height: 426 })).toBe(0.5);
  expect(fitScale({ width: 1280, height: 800 }, { width: 320, height: 800 })).toBe(0.25);
  expect(fitScale({ width: 393, height: 852 }, { width: 2000, height: 2000 })).toBe(1);
  expect(fitScale({ width: 393, height: 852 }, { width: 0, height: 500 })).toBe(0);
});

it('keeps HTML from servers before fixed viewports on its scrolling view', () => {
  // Earlier servers stored 840×768 for every HTML screen, laid out as a page.
  expect(fixedHtmlViewport({ ...phone('Old'), width: 840, height: 768 })).toBeUndefined();
  expect(fixedHtmlViewport({ ...phone('Shot'), mediaType: 'image/png' })).toBeUndefined();
  expect(fixedHtmlViewport(phone('Home'))).toEqual({ width: 393, height: 852 });
});

it('swipes through HTML screens drawn like pictures, previewing only around the one in view', async () => {
  const view = await render(
    <MockupReviewSheet {...sheet} screens={[phone('Home'), phone('Plans'), phone('Billing')]} />,
  );
  await layOut(view, 393, 600);

  // One horizontal pager as for images; no arrow buttons that would replace the swipe.
  expect(view.container.queryAll((node) => node.props.horizontal === true).length > 0).toBe(true);
  expect(screen.queryByRole('button', { name: 'Next screen' })).toBeNull();
  // The previews take no touches, so the swipe reaches the pager.
  expect(screen.getByTestId('mockup-frame-Home')).toHaveProp('pointerEvents', 'none');
  expect(screen.getByTestId('still:home-html')).toBeOnTheScreen();
  expect(screen.getByTestId('still:plans-html')).toBeOnTheScreen();
  expect(screen.queryByTestId('still:billing-html')).toBeNull();
  // Scaled to fit the stage: 600 high, so half of 852 would not fit but 600/852 does.
  const scale = 600 / 852;
  expect(screen.getByTestId('mockup-frame-Home')).toHaveStyle({
    width: 393 * scale,
    height: 600,
  });
});

it('opens a screen to try out and returns to the same screen in the review', async () => {
  const view = await render(
    <MockupReviewSheet
      {...sheet}
      screens={[phone('Home'), phone('Plans')]}
      initialScreen="Plans"
    />,
  );
  await layOut(view, 393, 600);

  await fireEvent.press(screen.getByRole('button', { name: 'Try Plans' }));
  expect(screen.getByText('Interactive')).toBeOnTheScreen();
  await layOut(view, 393, 700);
  expect(screen.getByTestId('live:plans-html')).toBeOnTheScreen();
  expect(sheet.onDecide).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: 'Close interactive mockup' }));
  expect(screen.queryByText('Interactive')).toBeNull();
  expect(screen.getByText('Plans')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
  expect(sheet.onDecide).toHaveBeenLastCalledWith('Plans', { verdict: 'approved' });
});

it('does not bring the interactive view back when the review is reopened', async () => {
  const screens = [phone('Home')];
  const view = await render(<MockupReviewSheet {...sheet} screens={screens} />);
  await layOut(view, 393, 600);
  await fireEvent.press(screen.getByRole('button', { name: 'Try Home' }));
  await view.rerender(<MockupReviewSheet {...sheet} screens={screens} visible={false} />);
  await view.rerender(<MockupReviewSheet {...sheet} screens={screens} />);
  expect(screen.queryByText('Interactive')).toBeNull();
});

it('shows the HTML screen in view in the chat and opens the review from it', async () => {
  const onOpen = jest.fn();
  const view = await render(
    <MockupPager
      sessionId="s1"
      screens={[phone('Home'), phone('Plans')]}
      current
      onOpen={onOpen}
    />,
  );
  await layOut(view, 360, 380);

  expect(screen.getByTestId('still:home-html')).toBeOnTheScreen();
  expect(screen.queryByTestId('still:plans-html')).toBeNull();
  expect(screen.getByText('Home · 1 of 2')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Review Home' }));
  expect(onOpen).toHaveBeenCalledWith('Home');
});
