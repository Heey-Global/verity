import { fireEvent, render } from '@testing-library/react-native';
import { useState } from 'react';
import { Platform } from 'react-native';

jest.mock('expo-modules-core', () => ({
  ...jest.requireActual('expo-modules-core'),
  requireOptionalNativeModule: () => null,
}));

import { PromptComposerInput } from '../components/PromptComposerInput';

it.each(['ios', 'android', 'web'] as const)(
  'preserves multiline editing without unsafe Return submission on %s',
  async (os) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    const onSend = jest.fn();
    function Composer() {
      const [value, setValue] = useState('draft');
      return (
        <PromptComposerInput
          testID="composer-input"
          value={value}
          onChangeText={setValue}
          submitOnReturn
          onSend={onSend}
        />
      );
    }
    const ui = await render(<Composer />);
    const input = ui.getByTestId('composer-input');
    await fireEvent(input, 'keyPress', { nativeEvent: { key: 'Enter' } });
    await fireEvent.changeText(input, 'draft\n');
    expect(ui.getByTestId('composer-input').props.value).toBe('draft\n');
    expect(onSend).not.toHaveBeenCalled();
  },
);
