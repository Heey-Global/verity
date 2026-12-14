jest.mock('../../lib/client', () => ({ createVerityClient: () => null }));
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));
jest.mock('../../hooks/useAttachmentImageSource', () => ({ useAttachmentImageSource: () => null }));
jest.mock('../../hooks/useAttachmentMenuAnchor', () => ({
  useAttachmentMenuAnchor: (_button: unknown, onOpen: (anchor: object) => void) => () =>
    onOpen({ x: 1, y: 2, width: 3, height: 4 }),
}));

import { fireEvent, render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { Composer, type ComposerProps } from './Composer';

const base: ComposerProps = {
  value: '',
  onChangeText: jest.fn(),
  onSend: jest.fn(),
  canSend: false,
  placeholder: 'Message this agent…',
  voiceState: 'idle',
  onMic: jest.fn(),
};

const disabledOf = (element: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  element.props.accessibilityState?.disabled;

it('opens the add menu from the plus only where the caller offers one', async () => {
  const onAttach = jest.fn();
  const screen = await render(<Composer {...base} onAttach={onAttach} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Add content or connect a service' }));
  expect(onAttach).toHaveBeenCalledWith({ x: 1, y: 2, width: 3, height: 4 });

  await screen.rerender(<Composer {...base} />);
  expect(disabledOf(screen.getByRole('button', { name: 'Add content or connect a service' }))).toBe(
    true,
  );
});

it('turns the empty send slot into Stop while a session turn runs', async () => {
  const onStop = jest.fn();
  const screen = await render(<Composer {...base} running onStop={onStop} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Agent is working — tap to stop' }));
  expect(onStop).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();

  // With something to send, sending wins over stopping.
  await screen.rerender(<Composer {...base} running onStop={onStop} value="more" canSend />);
  expect(screen.getByRole('button', { name: 'Send message' })).toBeTruthy();

  // Without a Stop handler (Verity's panel) a running state never hides Send.
  await screen.rerender(<Composer {...base} running />);
  expect(screen.getByRole('button', { name: 'Send message' })).toBeTruthy();
});

it('previews attachments with a remove control and the leading slot beside the plus', async () => {
  const onRemove = jest.fn();
  const screen = await render(
    <Composer
      {...base}
      attachments={[
        { kind: 'file', fileName: 'notes.pdf', mediaType: 'application/pdf', data: '' },
      ]}
      onRemoveAttachment={onRemove}
      actionsLeading={<Text>Opus</Text>}
    />,
  );
  expect(screen.getByLabelText('File notes.pdf')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Remove attachment 1' }));
  expect(onRemove).toHaveBeenCalledWith(0);
  expect(screen.getByText('Opus')).toBeTruthy();
});

it('offers continuous dictation only when the caller handles a long press', async () => {
  const screen = await render(<Composer {...base} onMicLongPress={jest.fn()} />);
  expect(
    screen.getByRole('button', { name: 'Start voice dictation; hold for continuous dictation' }),
  ).toBeTruthy();
  await screen.rerender(<Composer {...base} />);
  expect(screen.getByRole('button', { name: 'Start voice dictation' })).toBeTruthy();
});
