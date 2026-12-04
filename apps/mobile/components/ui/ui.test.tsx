import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';

import {
  Button,
  CardHead,
  IconButton,
  ConfirmSheet,
  Row,
  SectionHeader,
  useConfirm,
  StatusDot,
  StatusTag,
  SystemNotice,
  TextField,
  ToggleRow,
} from './index';
import { darkTheme, lightTheme, toneColor } from '../../theme/tokens';
import { tint } from './tint';

describe('SectionHeader', () => {
  // Section headings are structure, not brand: a pink heading here would spend the
  // signature color the design system reserves for brand moments (§ 3).
  it('is a grey label heading, never the signature color', () => {
    render(<SectionHeader title="Claude" />);
    const heading = screen.getByRole('header', { name: 'Claude' });
    expect(heading).toHaveStyle({
      color: lightTheme.colors.textMuted,
      fontFamily: lightTheme.typography.label.fontFamily,
      letterSpacing: lightTheme.typography.label.letterSpacing,
    });
  });
});

describe('Button', () => {
  // A second tap on a loading button would run the action twice.
  it('locks while loading and keeps its label next to the spinner', () => {
    const onPress = jest.fn();
    render(<Button label="Activate" onPress={onPress} loading />);
    const button = screen.getByRole('button', { name: 'Activate' });
    expect(button).toBeDisabled();
    expect(button.props.accessibilityState).toMatchObject({ busy: true });
    expect(screen.getByText('Activate')).toBeOnTheScreen();
    expect(screen.getByTestId('button-spinner')).toBeOnTheScreen();
    fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('does not run while disabled', () => {
    const onPress = jest.fn();
    render(<Button label="Copy" onPress={onPress} disabled variant="secondary" />);
    fireEvent.press(screen.getByRole('button', { name: 'Copy' }));
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('Row', () => {
  // The action sits beside the pressable area so VoiceOver reaches both; drawn
  // inside as well, the row would show it twice or bury it in the row's label.
  it('draws its action once, outside the pressable area, in place of trailing', () => {
    const onPress = jest.fn();
    const onAct = jest.fn();
    render(
      <Row
        title="Ship it"
        onPress={onPress}
        trailing={<Text>Trailing value</Text>}
        action={<Button label="Act" variant="secondary" size="compact" onPress={onAct} />}
      />,
    );
    expect(screen.getAllByText('Act')).toHaveLength(1);
    expect(screen.queryByText('Trailing value')).toBeNull();
    fireEvent.press(screen.getByText('Act'));
    expect(onAct).toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText('Ship it'));
    expect(onPress).toHaveBeenCalled();
    screen.unmount();
    render(
      <Row
        title="Ship it"
        action={<Button label="Act" variant="secondary" size="compact" onPress={onAct} />}
      />,
    );
    expect(screen.getAllByText('Act')).toHaveLength(1);
  });

  // Dimmed on the wrapper and again on the pressable, a busy row fell to about
  // 16 % instead of the one disabled opacity.
  it('dims a disabled row with an action once, the action included', () => {
    render(
      <Row
        title="Ship it"
        onPress={jest.fn()}
        disabled
        action={<IconButton icon="play" accessibilityLabel="Act" disabled onPress={jest.fn()} />}
      />,
    );
    const opacities = (start: { parent: unknown } | null) => {
      const found: number[] = [];
      // Host views only: a wrapper component repeats the style it passes down.
      for (
        let node = start as (typeof start & { type: unknown; props: { style?: unknown } }) | null;
        node;
        node = node.parent as typeof node
      ) {
        if (typeof node.type !== 'string') continue;
        const style = StyleSheet.flatten(node.props.style as never) as
          { opacity?: number } | undefined;
        if (style?.opacity !== undefined && style.opacity < 1) found.push(style.opacity);
      }
      return found;
    };
    expect(opacities(screen.getByText('Ship it'))).toHaveLength(1);
    expect(opacities(screen.getByLabelText('Act'))).toHaveLength(1);
  });

  it('highlights the active destination and keeps its trailing content', () => {
    const { rerender } = render(
      <Row title="Session" active onPress={jest.fn()} trailing="Running" />,
    );
    const row = screen.getByRole('button', { name: 'Session, Running' });
    expect(row.props.accessibilityState).toMatchObject({ selected: true });
    expect(row).toHaveStyle({ backgroundColor: lightTheme.colors.surfaceAlt });
    expect(screen.getByText('Running')).toBeOnTheScreen();
    rerender(<Row title="Session" onPress={jest.fn()} trailing="Running" />);
    expect(
      screen.getByRole('button', { name: 'Session, Running' }).props.accessibilityState,
    ).toMatchObject({
      selected: false,
    });
    expect(screen.getByRole('button', { name: 'Session, Running' })).not.toHaveStyle({
      backgroundColor: lightTheme.colors.surfaceAlt,
    });
  });

  it('highlights the whole active row while keeping answers independently pressable', () => {
    const onOpen = jest.fn();
    const onAnswer = jest.fn();
    const { rerender } = render(
      <Row
        title="Question"
        active
        onPress={onOpen}
        answers={<Button label="Answer" onPress={onAnswer} />}
      />,
    );
    const row = screen.getByRole('button', { name: 'Question' });
    let container = row.parent!;
    while (container.findAllByProps({ accessibilityLabel: 'Answer' }).length === 0) {
      container = container.parent!;
    }
    expect(StyleSheet.flatten(container.props.style)).toMatchObject({
      backgroundColor: lightTheme.colors.surfaceAlt,
    });
    expect(container.findAllByProps({ accessibilityLabel: 'Answer' })).not.toHaveLength(0);
    fireEvent.press(screen.getByRole('button', { name: 'Answer' }));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
    rerender(
      <Row
        title="Question"
        onPress={onOpen}
        answers={<Button label="Answer" onPress={onAnswer} />}
      />,
    );
    expect(StyleSheet.flatten(container.props.style)).toBeUndefined();
  });

  // The pressable stops short of the action and the answers; lighting only it
  // splits the card into a lit and a dark part while the finger is down.
  it.each([
    ['answers', { answers: <Button label="Answer" onPress={jest.fn()} /> }],
    [
      'an action',
      { action: <IconButton icon="x" accessibilityLabel="Answer" onPress={jest.fn()} /> },
    ],
    [
      'an action and answers',
      {
        action: <IconButton icon="x" accessibilityLabel="Dismiss" onPress={jest.fn()} />,
        answers: <Button label="Answer" onPress={jest.fn()} />,
      },
    ],
  ])('lights the whole row while a row with %s is pressed', (_, extra) => {
    render(<Row title="Question" onPress={jest.fn()} {...extra} />);
    const row = screen.getByRole('button', { name: 'Question' });
    let container = row.parent!;
    while (container.findAllByProps({ accessibilityLabel: 'Answer' }).length === 0) {
      container = container.parent!;
    }
    const pressedColor = tint(lightTheme.colors.text, 'neutral');
    const background = (node: typeof row) =>
      (StyleSheet.flatten(node.props.style) as { backgroundColor?: string } | undefined)
        ?.backgroundColor;
    expect(background(container)).toBeUndefined();
    fireEvent(row, 'pressIn');
    expect(background(container)).toBe(pressedColor);
    // Lit once, on the outside: a second translucent layer would show as a step.
    // Asked of the style function itself, since a fired event does not set the
    // pressed state Pressable hands to it.
    let pressable = row;
    while (typeof pressable.props.style !== 'function') pressable = pressable.parent!;
    const style = pressable.props.style as (state: { pressed: boolean }) => unknown;
    expect(
      (StyleSheet.flatten(style({ pressed: true }) as never) as { backgroundColor?: string })
        .backgroundColor,
    ).toBeUndefined();
    fireEvent(row, 'pressOut');
    expect(background(container)).toBeUndefined();
  });

  // A plain row keeps its active highlight while pressed; a wrapped one must
  // not trade it for the pressed tint, or the selection flickers on every tap.
  it('keeps the active highlight while an active row with answers is pressed', () => {
    render(
      <Row
        title="Question"
        active
        onPress={jest.fn()}
        answers={<Button label="Answer" onPress={jest.fn()} />}
      />,
    );
    const row = screen.getByRole('button', { name: 'Question' });
    let container = row.parent!;
    while (container.findAllByProps({ accessibilityLabel: 'Answer' }).length === 0) {
      container = container.parent!;
    }
    fireEvent(row, 'pressIn');
    expect(StyleSheet.flatten(container.props.style)).toMatchObject({
      backgroundColor: lightTheme.colors.surfaceAlt,
    });
  });

  // The chevron promises navigation; a row that only acts in place must not show it.
  it('shows the chevron only for rows that navigate', () => {
    // Count the drawn glyph (the mocked Feather host), not the wrappers around it.
    const chevrons = () =>
      screen
        .UNSAFE_queryAllByProps({ name: 'chevron-right' })
        .filter((node) => (node.type as unknown) === 'Feather');
    const { rerender } = render(<Row title="Copy last recording" onPress={jest.fn()} />);
    expect(chevrons()).toHaveLength(0);
    rerender(<Row title="Diagnostics" onPress={jest.fn()} navigates />);
    expect(chevrons()).toHaveLength(1);
  });

  it('retains attention and success icon colors on navigable status rows', () => {
    const { rerender } = render(
      <Row
        title="Finding"
        leading={{ icon: 'shield', intent: 'needsSetup' }}
        onPress={jest.fn()}
        navigates
      />,
    );
    const icon = () =>
      screen
        .UNSAFE_getAllByProps({ name: 'shield' })
        .find((node) => (node.type as unknown) === 'Feather')!;
    expect(icon().props.color).toBe(lightTheme.colors.attention);
    rerender(
      <Row
        title="Fixed"
        leading={{ icon: 'shield', intent: 'ready' }}
        onPress={jest.fn()}
        navigates
      />,
    );
    expect(icon().props.color).toBe(lightTheme.colors.success);
  });

  // VoiceOver hears a pressable row as one element; a status left out of its
  // label is a state nobody hears.
  it('speaks the subtitle and trailing status as part of a pressable row', () => {
    render(
      <Row
        title="Server update"
        subtitle="4.36.0 available"
        trailing={<StatusTag intent="needsSetup" label="Update" />}
        onPress={jest.fn()}
        navigates
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Server update, 4.36.0 available, Update' }),
    ).toBeOnTheScreen();
  });

  // VoiceOver hears a pressable row as one element, so a button inside it is
  // an action nobody using VoiceOver can reach.
  it('warns about a button inside a pressable row', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(
      <Row
        title="Recording"
        onPress={jest.fn()}
        trailing={<Button label="Copy" size="compact" onPress={jest.fn()} />}
      />,
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot be reached by VoiceOver'));
    warn.mockRestore();
  });

  // A single-choice list must read as one control: the selected option is
  // announced as checked, and no option promises navigation.
  it('announces an option of a single-choice list as a checked or unchecked radio', () => {
    render(
      <>
        <Row title="Claude" selected onPress={jest.fn()} navigates />
        <Row title="Codex" selected={false} onPress={jest.fn()} trailing="Default" />
      </>,
    );
    expect(screen.getByRole('radio', { name: 'Claude' }).props.accessibilityState).toMatchObject({
      checked: true,
    });
    // An unselected option shows nothing trailing, so the check mark is the only mark.
    expect(screen.getByRole('radio', { name: 'Codex' }).props.accessibilityState).toMatchObject({
      checked: false,
    });
    expect(screen.queryByText('Default')).toBeNull();
    const glyphs = (name: string) =>
      screen
        .UNSAFE_queryAllByProps({ name })
        .filter((node) => (node.type as unknown) === 'Feather');
    expect(glyphs('check')).toHaveLength(1);
    expect(glyphs('chevron-right')).toHaveLength(0);
  });

  // Several rights can hold at once: announced as radios, a screen reader would
  // promise that checking one clears the others.
  it('announces an option of a multiple-choice list as a checkbox', () => {
    render(
      <>
        <Row title="Can edit" selected multiple onPress={jest.fn()} />
        <Row title="Can manage" selected={false} multiple onPress={jest.fn()} />
      </>,
    );
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(
      screen.getByRole('checkbox', { name: 'Can edit' }).props.accessibilityState,
    ).toMatchObject({ checked: true });
    expect(
      screen.getByRole('checkbox', { name: 'Can manage' }).props.accessibilityState,
    ).toMatchObject({ checked: false });
  });

  // Cyan marks what can be tapped (docs/design-system.md § 2): a row icon in
  // the action color on a row that does nothing would promise an action.
  it('colors the icon of a tappable row and leaves an inert row grey', () => {
    const iconColor = (icon: string) =>
      screen
        .UNSAFE_queryAllByProps({ name: icon })
        .find((node) => (node.type as unknown) === 'Feather')?.props.color as string;
    render(
      <>
        <Row title="Diagnostics" leading={{ icon: 'activity' }} onPress={jest.fn()} />
        <Row title="Version" leading={{ icon: 'info' }} />
        <Row
          title="Verity Premium"
          leading={{ icon: 'zap', signature: true }}
          onPress={jest.fn()}
        />
      </>,
    );
    // Whichever theme the test renderer runs, the icon takes that theme's role.
    const role = (key: 'action' | 'textMuted' | 'signature') => [
      lightTheme.colors[key],
      darkTheme.colors[key],
    ];
    expect(role('action')).toContain(iconColor('activity'));
    expect(role('textMuted')).toContain(iconColor('info'));
    expect(role('signature')).toContain(iconColor('zap'));
  });

  // A long status ("Starting secure workspace…") once took the whole row and left
  // the title as a column of single letters.
  it.each([
    ['transient', <StatusDot key="t" intent="transient" label="Starting secure workspace…" />],
    ['ready', <StatusDot key="r" intent="ready" label="Starting secure workspace…" />],
    ['tag', <StatusTag key="g" intent="needsSetup" label="Starting secure workspace…" />],
  ])('keeps a long %s status from crowding out the title', (_, status) => {
    render(<Row title="Sandbox" trailing={status} onPress={jest.fn()} navigates />);
    expect(screen.getByText('Starting secure workspace…').props.numberOfLines).toBe(1);
    const trailing = screen
      .UNSAFE_getAllByType(View)
      .find((node) => StyleSheet.flatten(node.props.style)?.maxWidth === '45%');
    expect(trailing).toBeDefined();
  });

  it('renders a plain trailing value as muted text', () => {
    render(<Row title="Tasks" trailing="On" />);
    expect(screen.getByText('On')).toBeOnTheScreen();
  });
});

describe('ToggleRow', () => {
  it('is one switch for the whole row and reports its state', () => {
    const onValueChange = jest.fn();
    render(<ToggleRow title="Online sharing" value onValueChange={onValueChange} />);
    const row = screen.getByRole('switch', { name: 'Online sharing' });
    expect(row.props.accessibilityState).toMatchObject({ checked: true });
    fireEvent.press(row);
    expect(onValueChange).toHaveBeenCalledWith(false);
  });

  it('cannot be flipped again while the server confirms the last change', () => {
    const onValueChange = jest.fn();
    render(<ToggleRow title="Remote access" value onValueChange={onValueChange} switching />);
    fireEvent.press(screen.getByRole('switch', { name: 'Remote access' }));
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe('TextField', () => {
  // Inline text sits in a card whose head already names it: a second visible
  // label repeats the head, but VoiceOver still needs the field's name.
  it('drops the visible label and field chrome inline, but keeps the field named', () => {
    render(
      <TextField label="Project instructions" value="Rules" onChangeText={jest.fn()} inline />,
    );
    expect(screen.queryByText('Project instructions')).toBeNull();
    const input = screen.getByLabelText('Project instructions');
    let ancestor = input.parent;
    while (ancestor && ancestor.type !== View) ancestor = ancestor.parent;
    const field = StyleSheet.flatten(ancestor!.props.style);
    expect(field.borderWidth).toBe(0);
    expect(field.backgroundColor).toBe('transparent');
    fireEvent(input, 'focus');
    expect(StyleSheet.flatten(ancestor!.props.style).borderWidth).toBe(0);
  });

  it('keeps a native stacking context around the input before and after focus', () => {
    render(<TextField label="Meeting link" value="" onChangeText={jest.fn()} keyboardType="url" />);
    const input = screen.getByLabelText('Meeting link');
    // Fabric otherwise reparents the input when the focus shadow first appears,
    // dismissing the native keyboard. Jest does not simulate native flattening.
    let ancestor = input.parent;
    while (ancestor && ancestor.type !== View) ancestor = ancestor.parent;
    const container = ancestor!;
    expect(container.props.collapsable).toBe(false);
    fireEvent(input, 'focus');
    expect(screen.getByLabelText('Meeting link')).toBe(input);
    expect(container.props.collapsable).toBe(false);
    fireEvent(input, 'blur');
    expect(container.props.collapsable).toBe(false);
  });

  // The spec keeps invalid input in place so it can be corrected.
  it('keeps the entered text and explains the error in a hint box', () => {
    render(
      <TextField
        label="Uplink subscription key"
        value="sk-9c10"
        onChangeText={jest.fn()}
        error={{ title: 'Key not recognized', message: 'Check it in your account.' }}
      />,
    );
    expect(screen.getByLabelText('Uplink subscription key').props.value).toBe('sk-9c10');
    // One alert element, so VoiceOver reads title and sentence together.
    expect(
      screen.getByRole('alert', { name: 'Key not recognized. Check it in your account.' }),
    ).toBeOnTheScreen();
  });

  // Autocorrect rewrites keys and addresses; it must stay on for prose.
  it('turns off autocorrect only for literal input', () => {
    render(
      <>
        <TextField label="Notes" value="" onChangeText={jest.fn()} multiline />
        <TextField label="Server address" value="" onChangeText={jest.fn()} keyboardType="url" />
      </>,
    );
    expect(screen.getByLabelText('Notes').props.autoCorrect).toBeUndefined();
    expect(screen.getByLabelText('Server address').props.autoCorrect).toBe(false);
  });

  // A pasted certificate corrected or capitalized by the keyboard no longer verifies.
  it('turns off autocorrect for literal multiline input', () => {
    render(<TextField label="Private key" value="" onChangeText={jest.fn()} multiline literal />);
    expect(screen.getByLabelText('Private key').props.autoCorrect).toBe(false);
    expect(screen.getByLabelText('Private key').props.autoCapitalize).toBe('none');
    expect(screen.getByLabelText('Private key').props.spellCheck).toBe(false);
  });

  // Two fields both labelled "Token" would be indistinguishable to VoiceOver,
  // including the control that reveals one of them.
  it('speaks the override label for the field and its reveal control', () => {
    render(
      <TextField
        label="Token"
        accessibilityLabel="Transcription token"
        value="t"
        onChangeText={jest.fn()}
        secret
      />,
    );
    expect(screen.getByLabelText('Transcription token')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Show Transcription token' })).toBeOnTheScreen();
  });

  // A subscription key offered to the password manager ends up stored as a
  // password; the platform at least has to be told not to.
  it('masks a secret, asks the platform to keep it out of autofill and reveals it', () => {
    render(<TextField label="Key" value="secret" onChangeText={jest.fn()} secret />);
    const input = screen.getByLabelText('Key');
    expect(input.props.secureTextEntry).toBe(true);
    expect(input.props.textContentType).toBe('none');
    expect(input.props.autoComplete).toBe('off');
    expect(input.props.importantForAutofill).toBe('no');
    fireEvent.press(screen.getByRole('button', { name: 'Show Key' }));
    expect(screen.getByLabelText('Key').props.secureTextEntry).toBe(false);
  });
});

describe('Status', () => {
  it('always names the state in words, not just in color', () => {
    render(
      <>
        <StatusTag intent="ready" label="Active" />
        <StatusDot intent="needsSetup" label="Rejected" />
      </>,
    );
    expect(screen.getByText('Active')).toBeOnTheScreen();
    expect(screen.getByLabelText('Active, ready')).toBeOnTheScreen();
    expect(screen.getByText('Rejected')).toBeOnTheScreen();
    expect(screen.getByLabelText('Rejected, needs attention')).toBeOnTheScreen();
  });

  it('shows a spinner for transient states instead of a colored tag', () => {
    render(<StatusTag intent="transient" label="Connecting" />);
    expect(screen.getByLabelText('Connecting, in progress')).toBeOnTheScreen();
    expect(screen.UNSAFE_getByType(require('react-native').ActivityIndicator)).toBeTruthy();
  });
});

describe('ConfirmSheet', () => {
  function renderSheet(onConfirm: () => void | Promise<void>, onCancel = jest.fn()) {
    render(
      <ConfirmSheet
        visible
        title="Turn off Online sharing?"
        message="Active public links will be revoked."
        confirmLabel="Turn off"
        destructive
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    return onCancel;
  }

  // Dismissing must never be read as consent to the destructive action.
  it('cancels when dismissed through the scrim and never confirms', () => {
    const onConfirm = jest.fn();
    const onCancel = renderSheet(onConfirm);
    fireEvent.press(screen.getByTestId('sheet-scrim'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('announces the question when it opens', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    renderSheet(jest.fn());
    expect(announce).toHaveBeenCalledWith(
      'Turn off Online sharing? Active public links will be revoked.',
    );
    announce.mockRestore();
  });

  // Two taps in the same frame both see the unlocked state; only one may run.
  it('starts the action once for two taps before the next render', () => {
    const onConfirm = jest.fn(() => new Promise<void>(() => undefined));
    renderSheet(onConfirm);
    // The Button component's own handler, called twice without a render between.
    const press = screen.UNSAFE_getByProps({ label: 'Turn off' }).props.onPress as () => void;
    // One act(): both taps land before React renders again.
    act(() => {
      press();
      press();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('locks itself while the action runs and reopens for another try after a failure', async () => {
    let fail!: (error: Error) => void;
    const onConfirm = jest.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    const onCancel = renderSheet(onConfirm);
    fireEvent.press(screen.getByRole('button', { name: 'Turn off' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeDisabled();
    fireEvent.press(screen.getByTestId('sheet-scrim'));
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => {
      fail(new Error('offline'));
    });
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled();
  });
});

describe('useConfirm', () => {
  function Screen({ onConfirm }: { onConfirm: () => void | Promise<void> }) {
    const [confirm, sheet] = useConfirm();
    return (
      <>
        <Button
          label="Remove device"
          onPress={() =>
            confirm({
              title: 'Remove paired device?',
              message: 'This device will lose access to Verity.',
              confirmLabel: 'Remove',
              destructive: true,
              onConfirm,
            })
          }
        />
        {sheet}
      </>
    );
  }

  // Asking is not doing: the action runs only from the sheet's own button.
  it('runs the action only after it is confirmed, then closes', async () => {
    const onConfirm = jest.fn();
    render(<Screen onConfirm={onConfirm} />);
    fireEvent.press(screen.getByRole('button', { name: 'Remove device' }));
    expect(screen.getByText('Remove paired device?')).toBeOnTheScreen();
    expect(onConfirm).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('never runs the action when cancelled', () => {
    const onConfirm = jest.fn();
    render(<Screen onConfirm={onConfirm} />);
    fireEvent.press(screen.getByRole('button', { name: 'Remove device' }));
    fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  // A failed action keeps the question open for another try.
  it('stays open when the action fails', async () => {
    const onConfirm = jest.fn().mockRejectedValue(new Error('offline'));
    render(<Screen onConfirm={onConfirm} />);
    fireEvent.press(screen.getByRole('button', { name: 'Remove device' }));
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    });
    expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
  });

  function Asking({
    onConfirm,
    afterSheet = false,
  }: {
    onConfirm: (option: boolean) => void;
    afterSheet?: boolean;
  }) {
    const [confirm, sheet] = useConfirm();
    return (
      <>
        <Button
          label="Delete session"
          onPress={() =>
            confirm({
              title: 'Delete session?',
              message: 'It is removed.',
              confirmLabel: 'Delete',
              option: { title: 'Use for the Wiki', initial: true },
              afterSheet,
              onConfirm,
            })
          }
        />
        {sheet}
      </>
    );
  }

  // The switch is part of the answer: its final value, not its initial one,
  // reaches the action.
  it('hands the switch’s final value to the action', async () => {
    const onConfirm = jest.fn();
    render(<Asking onConfirm={onConfirm} />);
    fireEvent.press(screen.getByRole('button', { name: 'Delete session' }));
    fireEvent.press(screen.getByText('Use for the Wiki'));
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    });
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  // Asked right after another sheet closed, it waits for that sheet's fade-out,
  // but it does appear even when the interaction never settles.
  it('appears after a closing sheet has faded out', () => {
    jest.useFakeTimers();
    try {
      render(<Asking onConfirm={jest.fn()} afterSheet />);
      fireEvent.press(screen.getByRole('button', { name: 'Delete session' }));
      expect(screen.queryByText('Delete session?')).toBeNull();
      act(() => jest.advanceTimersByTime(400));
      expect(screen.getByText('Delete session?')).toBeOnTheScreen();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('tint', () => {
  // A role that is not six-digit hex would turn `${color}24` into an invalid color.
  // Components tint roles inside StyleSheet.create; a role that cannot be
  // tinted would crash every screen as soon as that theme is active. The roles
  // are read from the components, so a newly tinted role is covered too.
  const tintedRoles = [
    ...new Set(
      readdirSync(__dirname)
        .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
        .flatMap((file) =>
          [
            ...readFileSync(join(__dirname, file), 'utf8').matchAll(
              /tint\(\s*theme\.colors\.(\w+)/g,
            ),
          ].map((match) => match[1] as keyof typeof darkTheme.colors),
        ),
    ),
  ];

  it('finds the tinted roles', () => {
    expect(tintedRoles.length).toBeGreaterThan(0);
  });

  it.each([
    ['dark', darkTheme],
    ['light', lightTheme],
  ])('can tint every role the components tint in the %s theme', (_, theme) => {
    for (const role of tintedRoles) {
      expect(() => tint(theme.colors[role] as string, 'fill')).not.toThrow();
    }
  });

  it.each([
    ['neutral', '0f', 6],
    ['fill', '24', 14],
    ['ring', '33', 20],
    ['border', '59', 35],
  ] as const)(
    'preserves hex output and supports web variables at %s strength',
    (strength, alpha, percentage) => {
      expect(tint('#18c8f5', strength)).toBe(`#18c8f5${alpha}`);
      expect(tint('#ABCDEF', strength)).toBe(`#ABCDEF${alpha}`);
      expect(tint('var(--colors-action)', strength)).toBe(
        `color-mix(in srgb, var(--colors-action) ${percentage}%, transparent)`,
      );
    },
  );

  it.each([
    'rgba(3,4,8,0.72)',
    'red',
    '#abc',
    '#12345678',
    'var()',
    'var(colors-action)',
    'var(--x) trailing',
  ])('rejects unsupported color %s', (color) => {
    expect(() => tint(color, 'fill')).toThrow(/six-digit hex role color or CSS variable reference/);
  });
});

describe('toneColor', () => {
  // Session rows, tools and events are coloured from data tones; a tone that
  // resolved to undefined would draw an invisible dot without any error.
  it.each([
    ['dark', darkTheme],
    ['light', lightTheme],
  ])('draws every data tone in a role of the %s theme', (_, theme) => {
    const roles = Object.values(theme.colors);
    for (const tone of ['idle', 'active', 'attention', 'done', 'danger'] as const) {
      expect(roles).toContain(toneColor(theme.colors, tone));
    }
    expect(toneColor(theme.colors, 'danger')).toBe(theme.colors.attention);
    expect(toneColor(theme.colors, 'done')).toBe(theme.colors.success);
  });
});

describe('CardHead', () => {
  it('shows an approval subject in full when requested', () => {
    const title = `Send to session ${'destination'.repeat(8)}?`;
    const view = render(<CardHead title={title} wrapTitle />);
    expect(screen.getByText(title).props.numberOfLines).toBeUndefined();
    view.rerender(<CardHead title={title} />);
    expect(screen.getByText(title).props.numberOfLines).toBe(2);
  });

  it('draws a leading mark in the same tile a row uses', () => {
    render(<CardHead title="acme/api" leading={{ element: <View testID="host-mark" /> }} />);
    let tile = screen.getByTestId('host-mark').parent;
    while (tile && (tile.type !== View || tile.props.style === undefined)) tile = tile.parent;
    expect(StyleSheet.flatten(tile!.props.style)).toMatchObject({ width: 32, height: 32 });
  });

  // Sharing the row's trailing rule (shrink, at most 45 %) cut a card's tag to
  // "PERMISSI…" beside the dismiss button; the tag is the card's verdict.
  it('keeps the status tag whole and lets the title give way', () => {
    render(
      <CardHead
        title="Run trusted command with 2 secrets?"
        trailing={<StatusTag intent="needsSetup" label="Permission" />}
        onDismiss={() => undefined}
      />,
    );
    const style = StyleSheet.flatten(screen.getByTestId('card-head-trailing').props.style);
    expect(style.flexShrink).toBe(0);
    expect(style.maxWidth).toBeUndefined();
  });
});

describe('SystemNotice', () => {
  // Raw diagnostics are never the explanation: they stay folded until asked for.
  it('keeps technical output behind Details and names the state in words', () => {
    render(
      <SystemNotice
        intent="needsSetup"
        title="Agent couldn’t start"
        detail="Your message wasn’t sent to the agent."
        technical="codex: refused"
      />,
    );
    expect(screen.getByText('Agent couldn’t start')).toBeOnTheScreen();
    expect(screen.getByLabelText('Agent couldn’t start, needs attention')).toBeOnTheScreen();
    expect(screen.queryByText('codex: refused')).toBeNull();
    fireEvent.press(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('codex: refused')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Hide details' }));
    expect(screen.queryByText('codex: refused')).toBeNull();
  });

  it('shows progress with a spinner and opens its target when it links somewhere', () => {
    const onPress = jest.fn();
    const { rerender } = render(<SystemNotice intent="transient" title="Preparing" />);
    expect(screen.getByLabelText('Preparing, in progress')).toBeOnTheScreen();
    rerender(
      <SystemNotice
        intent="unknown"
        title="Agent planned 3 steps"
        link="Tasks"
        onPress={onPress}
        accessibilityLabel="Agent planned 3 steps. Open Tasks"
      />,
    );
    fireEvent.press(screen.getByRole('button', { name: 'Agent planned 3 steps. Open Tasks' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
