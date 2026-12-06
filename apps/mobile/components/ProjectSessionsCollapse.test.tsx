import { queryNativeHosts } from '../__tests__/support/nativeHosts';
import { useState } from 'react';
import { StyleSheet, TextInput } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { ProjectSessionsCollapse } from './ProjectSessionsCollapse';

function Draft() {
  const [value, setValue] = useState('');
  return <TextInput accessibilityLabel="Session draft" value={value} onChangeText={setValue} />;
}

function content(collapsed: boolean) {
  return (
    <ProjectSessionsCollapse collapsed={collapsed}>
      <Draft />
    </ProjectSessionsCollapse>
  );
}

it('follows every collapse value immediately while retaining session state', async () => {
  const view = await render(content(false));
  const wrapper = () => queryNativeHosts(view, 'View').find((node) => node.props.pointerEvents)!;
  await fireEvent.changeText(screen.getByLabelText('Session draft'), 'unfinished');

  expect(StyleSheet.flatten(wrapper().props.style).display).toBe('flex');
  await view.rerender(content(true));
  expect(StyleSheet.flatten(wrapper().props.style).display).toBe('none');
  expect(wrapper().props.pointerEvents).toBe('none');
  expect(screen.queryByLabelText('Session draft')).toBeNull();

  // A poll confirming the optimistic target rerenders with the same value.
  // It must remain settled instead of starting another transition.
  await view.rerender(content(true));
  expect(StyleSheet.flatten(wrapper().props.style).display).toBe('none');

  await view.rerender(content(false));
  expect(StyleSheet.flatten(wrapper().props.style).display).toBe('flex');
  expect(wrapper().props.pointerEvents).toBe('auto');
  expect(screen.getByLabelText('Session draft')).toHaveDisplayValue('unfinished');

  await view.rerender(content(true));
  expect(StyleSheet.flatten(wrapper().props.style).display).toBe('none');
});
