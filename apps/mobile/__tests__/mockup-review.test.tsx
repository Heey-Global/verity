import { fireEvent, render, screen } from '@testing-library/react-native';
import type { MockupScreenView } from '@verity/mobile';

jest.mock('../hooks/useAttachmentImageSource', () => ({
  useAttachmentImageSource: () => undefined,
}));

jest.mock('../components/session/HtmlMockupPreview', () => ({
  HtmlMockupPreview: ({ sessionId, attachment }: { sessionId: string; attachment: string }) =>
    require('react').createElement(require('react-native').View, {
      testID: `${sessionId}:${attachment}`,
    }),
}));

import { MockupPager, MockupReviewSheet } from '../components/session/MockupReview';

const html: MockupScreenView = {
  name: 'Pricing',
  attachment: 'pricing-html',
  mediaType: 'text/html',
  width: 840,
  height: 768,
  verdict: 'open',
};

const image: MockupScreenView = {
  ...html,
  name: 'Screenshot',
  attachment: 'pricing-image',
  mediaType: 'image/png',
};

it('describes an active HTML screen in chat without adding another review entry', async () => {
  await render(
    <MockupPager sessionId="embedded-session" screens={[html]} current onOpen={jest.fn()} />,
  );

  expect(screen.getByText('Interactive mockup')).toBeOnTheScreen();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByTestId(`embedded-session:${html.attachment}`)).toBeNull();
});

it('opens the archived HTML attachment without allowing marks', async () => {
  await render(
    <MockupPager
      sessionId="embedded-session"
      screens={[html]}
      current={false}
      onOpen={jest.fn()}
    />,
  );

  await fireEvent.press(screen.getByRole('button', { name: 'View Pricing mockup' }));

  expect(await screen.findByTestId(`embedded-session:${html.attachment}`)).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Implement plan' })).toBeNull();
});

it('switches viewport widths when there is room and marks the selected screen', async () => {
  const onDecide = jest.fn().mockResolvedValue(true);
  const sheet = await render(
    <MockupReviewSheet
      sessionId="embedded-session"
      visible
      screens={[html, image]}
      title="Mockups"
      initialScreen={html.name}
      deciding={false}
      error={undefined}
      onDecide={onDecide}
      onComplete={jest.fn()}
      onImplement={jest.fn()}
      onClose={jest.fn()}
    />,
  );

  expect(screen.queryByRole('button', { name: 'Desktop' })).toBeNull();
  const stage = sheet.container.queryAll((node) => typeof node.props.onLayout === 'function')[0];
  if (stage === undefined) throw new Error('Missing review stage layout handler');
  await fireEvent(stage, 'layout', { nativeEvent: { layout: { width: 1024 } } });
  expect(screen.getByRole('button', { name: 'Desktop', selected: true })).toBeOnTheScreen();
  expect(screen.getByTestId('mockup-preview-viewport')).toHaveStyle({ maxWidth: 1024 });
  await fireEvent.press(screen.getByRole('button', { name: 'Phone' }));
  expect(screen.getByTestId('mockup-preview-viewport')).toHaveStyle({ maxWidth: 393 });
  expect(screen.getByRole('button', { name: 'Phone', selected: true })).toBeOnTheScreen();
  expect(await screen.findByTestId(`embedded-session:${html.attachment}`)).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
  expect(onDecide).toHaveBeenLastCalledWith(html.name, { verdict: 'approved' });

  await fireEvent.press(screen.getByRole('button', { name: 'Next screen' }));
  expect(screen.queryByTestId(`embedded-session:${html.attachment}`)).toBeNull();
  expect(screen.getByLabelText('Screenshot mockup')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Discard' }));
  expect(onDecide).toHaveBeenLastCalledWith(image.name, { verdict: 'discarded' });
});
