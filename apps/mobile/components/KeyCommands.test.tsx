import { fireEvent, render } from '@testing-library/react-native';
import { View } from 'react-native';

jest.mock('expo-modules-core', () => ({
  ...jest.requireActual('expo-modules-core'),
  requireOptionalNativeModule: () => ({}),
  requireNativeViewManager: () => {
    const { View: NativeView } = jest.requireActual<typeof import('react-native')>('react-native');
    return (props: React.ComponentProps<typeof NativeView>) => (
      <NativeView {...props} testID="native-key-commands" />
    );
  },
}));

import { KeyCommands } from './KeyCommands';

it('forwards native chat and task microphone actions separately', async () => {
  const onVoice = jest.fn();
  const ui = await render(
    <KeyCommands onZoom={jest.fn()} onVoice={onVoice}>
      <View />
    </KeyCommands>,
  );
  const native = ui.getByTestId('native-key-commands');
  await fireEvent(native, 'voice', { nativeEvent: { action: 'toggle' } });
  await fireEvent(native, 'voice', { nativeEvent: { action: 'task' } });
  expect(onVoice.mock.calls).toEqual([['toggle'], ['task']]);
});
