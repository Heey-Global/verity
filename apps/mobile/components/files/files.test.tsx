import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { FileActionMenu } from './FileActionMenu';
import { FileBreadcrumb } from './FileBreadcrumb';
import { FileNameDialog } from './FileNameDialog';
import { FileSheetHeader, HeaderIconButton, HeaderTextButton } from './FileSheetHeader';

describe('FileActionMenu', () => {
  it('puts the destructive action last, after every safe one', async () => {
    // Listed first by the caller on purpose: the menu, not the call site, decides
    // that delete is never the item a hurried tap lands on.
    await render(
      <FileActionMenu
        title="a.md"
        actions={[
          {
            key: 'delete',
            label: 'Delete…',
            icon: 'trash-2',
            destructive: true,
            onPress: () => {},
          },
          { key: 'rename', label: 'Rename…', icon: 'edit-3', onPress: () => {} },
        ]}
        onDismiss={() => {}}
      />,
    );

    const items = screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel);
    expect(items).toEqual(['Rename…', 'Delete…']);
  });

  it('closes before running the chosen action', async () => {
    const calls: string[] = [];
    await render(
      <FileActionMenu
        title="a.md"
        actions={[
          { key: 'rename', label: 'Rename…', icon: 'edit-3', onPress: () => calls.push('rename') },
        ]}
        onDismiss={() => calls.push('dismiss')}
      />,
    );

    await fireEvent.press(screen.getByLabelText('Rename…'));
    // An action that opens its own dialog must not find the menu still on top.
    expect(calls).toEqual(['dismiss', 'rename']);
  });
});

describe('FileBreadcrumb', () => {
  it('navigates to the root and to every folder but the current one', async () => {
    const visited: number[] = [];
    await render(
      <FileBreadcrumb
        rootIcon="book-open"
        rootLabel="Shared"
        segments={[
          { key: 'insights', name: 'insights' },
          { key: 'insights/uplink', name: 'uplink' },
        ]}
        onNavigate={(index) => visited.push(index)}
      />,
    );

    await fireEvent.press(screen.getByLabelText('Back to Shared'));
    await fireEvent.press(screen.getByLabelText('Back to insights'));
    await fireEvent.press(screen.getByLabelText('uplink'));
    expect(visited).toEqual([-1, 0]);
  });
});

describe('FileNameDialog', () => {
  const dialog = async (onSubmit: (name: string) => Promise<void>) =>
    await render(
      <FileNameDialog
        title="Rename file"
        initialName="a.md"
        confirmLabel="Rename"
        validate={(name) => (name === 'b.md' ? '"b.md" already exists here.' : null)}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );

  it('preselects the stem through the cross-platform selection prop', async () => {
    // Web inputs have no native setSelection method; autofocus must not call it.
    await dialog(async () => {});
    await fireEvent(screen.getByLabelText('File name'), 'focus');
    expect(screen.getByLabelText('File name').props.selection).toEqual({ start: 0, end: 1 });
    await fireEvent(screen.getByLabelText('File name'), 'selectionChange', {
      nativeEvent: { selection: { start: 0, end: 1 } },
    });
    expect(screen.getByLabelText('File name').props.selection).toBeUndefined();
  });

  it('offers no rename until the name changes to a valid one', async () => {
    const submitted: string[] = [];
    await dialog(async (name) => {
      submitted.push(name);
    });

    await fireEvent.press(screen.getByLabelText('Rename'));
    await fireEvent.changeText(screen.getByLabelText('File name'), 'b.md');
    expect(screen.getByText('"b.md" already exists here.')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Rename'));
    expect(submitted).toEqual([]);

    await fireEvent.changeText(screen.getByLabelText('File name'), 'c.md');
    await act(async () => {
      await fireEvent.press(screen.getByLabelText('Rename'));
    });
    expect(submitted).toEqual(['c.md']);
  });

  it('keeps a refused name editable and says why', async () => {
    // The agent can take the name between the check and the request; the
    // server's 409 must not close the dialog and lose what was typed.
    await dialog(() => Promise.reject(new Error('"c.md" already exists')));

    await fireEvent.changeText(screen.getByLabelText('File name'), 'c.md');
    await act(async () => {
      await fireEvent.press(screen.getByLabelText('Rename'));
    });

    expect(screen.getByText('"c.md" already exists')).toBeTruthy();
    expect(screen.getByLabelText('File name')).toHaveDisplayValue('c.md');
  });
});

describe('explorer styling', () => {
  it('takes every color from the theme', () => {
    // A hard-coded white glyph once needed a grey box behind it to stay visible,
    // and that box ended up on every icon in the explorer. Theme colors work in
    // both themes without one.
    const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    const { join } = jest.requireActual<typeof import('node:path')>('node:path');
    const offenders = readdirSync(__dirname)
      .filter((name) => name.endsWith('.tsx') && !name.endsWith('.test.tsx'))
      .filter((name) =>
        /['"]#[0-9a-f]{3,8}['"]/i.test(readFileSync(join(__dirname, name), 'utf8')),
      );
    expect(offenders).toEqual([]);
  });

  it('draws header actions without a fill or a frame', async () => {
    await render(
      <FileSheetHeader
        title="Files"
        leading={<HeaderTextButton label="Select All" onPress={() => {}} />}
        trailing={<HeaderIconButton icon="x" accessibilityLabel="Close files" onPress={() => {}} />}
      />,
    );

    for (const label of ['Select All', 'Close files']) {
      const style = StyleSheet.flatten(screen.getByLabelText(label).props.style);
      expect(style.backgroundColor).toBeUndefined();
      expect(style.borderWidth).toBeUndefined();
    }
  });
});
