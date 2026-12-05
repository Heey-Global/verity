jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
import { act, render, fireEvent } from '@testing-library/react-native';
import { TasksPanel } from './TasksPanel';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { dispatchTasks } from '../lib/taskDispatch';
import { saveTaskPreferences } from '../lib/taskPreferences';
import { createVerityClient } from '../lib/client';
import { patchTask, removeTask, useTasks } from '../lib/tasksStore';
import type { Task } from '@verity/mobile';
jest.mock('./files/FileRowActions', () => {
  const actual =
    jest.requireActual<typeof import('./files/FileRowActions')>('./files/FileRowActions');
  const { View } = require('react-native');
  return {
    ...actual,
    FileRowActions: (props: Parameters<typeof actual.FileRowActions>[0]) => (
      <View testID="task-file-actions" actionProps={props}>
        <actual.FileRowActions {...props} />
      </View>
    ),
  };
});
jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual<typeof import('react-native-gesture-handler')>(
    'react-native-gesture-handler',
  );
  return {
    ...actual,
    GestureHandlerRootView: (props: Parameters<typeof actual.GestureHandlerRootView>[0]) => (
      <actual.GestureHandlerRootView {...props} testID="task-gesture-root" />
    ),
  };
});
jest.mock('../lib/tasksStore', () => ({
  useTasks: jest.fn(),
  useTaskView: jest.fn(),
  patchTask: jest.fn(),
  refreshTasks: jest.fn(),
  removeTask: jest.fn(),
  resolveTaskConflict: jest.fn(),
}));
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
jest.mock('../lib/taskPreferences', () => {
  const React = require('react');
  let state = { tab: 'mine', projectId: null as string | null };
  const listeners = new Set<() => void>();
  return {
    useTaskPreferences: () =>
      React.useSyncExternalStore(
        (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => state,
      ),
    saveTaskPreferences: jest.fn(async (patch: { tab?: string; projectId?: string | null }) => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    }),
  };
});
beforeEach(() => {
  jest.mocked(dispatchTasks).mockReset();
  jest.mocked(router.push).mockClear();
  props.onClose.mockClear();
  jest.mocked(patchTask).mockClear();
  jest.mocked(removeTask).mockClear();
  void saveTaskPreferences({ tab: 'mine', projectId: null });
});
jest.mock('../lib/taskDispatch', () => ({ dispatchTasks: jest.fn() }));
jest.mock('../lib/taskAttachments', () => ({ openTaskAttachment: jest.fn() }));
const task: Task = {
  id: 't',
  title: 'General outcome',
  detail: null,
  projectId: null,
  sessionId: null,
  sourceSessionId: null,
  origin: 'user',
  attachments: [],
  status: 'open',
  result: null,
  sort: 0,
  revision: 1,
  createdAt: new Date().toISOString(),
  updatedAt: '',
  completedAt: null,
};
const props = {
  context: { projectId: null, sessionId: null },
  projects: [],
  side: 'right' as const,
  y: 100,
  onClose: jest.fn(),
  onCapture: jest.fn(),
};
it('offers no session action for tasks awaiting project assignment', async () => {
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  expect(ui.queryByText(/New Session/)).toBeNull();
  expect(ui.queryByText(/This Session/)).toBeNull();
});
it.each([
  ['+ New Session', 'Starting new session…', undefined],
  ['↳ This Session', 'Sending task to session…', 's'],
])('shows immediate feedback for %s until dispatch finishes', async (label, status, target) => {
  let resolve!: (id: string) => void;
  jest.mocked(dispatchTasks).mockReturnValue(new Promise((done) => (resolve = done)));
  const projectTask = { ...task, projectId: 'p' };
  jest.mocked(useTasks).mockReturnValue({ tasks: [projectTask], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  await fireEvent.press(ui.getByText(label));
  expect(ui.getByText(status)).toBeTruthy();
  expect(ui.getByRole('button', { name: '+ New Session' })).toBeDisabled();
  expect(ui.getByRole('button', { name: '↳ This Session' })).toBeDisabled();
  await fireEvent.press(ui.getByText(label));
  expect(dispatchTasks).toHaveBeenCalledTimes(1);
  expect(dispatchTasks).toHaveBeenCalledWith([projectTask], target);
  expect(props.onClose).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => resolve('created'));
  expect(ui.queryByText(status)).toBeNull();
  expect(props.onClose).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({
    pathname: '/session/[id]',
    params: { id: 'created' },
  });
});
it('clears dispatch feedback on failure and allows retry without closing the panel', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  let reject!: (error: Error) => void;
  jest.mocked(dispatchTasks).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  jest.mocked(useTasks).mockReturnValue({
    tasks: [{ ...task, projectId: 'p' }],
    pending: [],
    conflicts: [],
  });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  await fireEvent.press(ui.getByText('+ New Session'));
  await act(async () => reject(new Error('Connection lost')));
  expect(ui.queryByText('Starting new session…')).toBeNull();
  expect(alert).toHaveBeenCalledWith('Task action failed', 'Connection lost');
  expect(props.onClose).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(ui.getByRole('button', { name: '+ New Session' })).not.toBeDisabled();
  jest.mocked(dispatchTasks).mockResolvedValue('retry');
  await act(async () => await fireEvent.press(ui.getByText('+ New Session')));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'retry' } });
  alert.mockRestore();
});
it('offers both actions only in the matching project session', async () => {
  jest
    .mocked(useTasks)
    .mockReturnValue({ tasks: [{ ...task, projectId: 'p' }], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  expect(ui.getByText('+ New Session')).toBeTruthy();
  expect(ui.getByText('↳ This Session')).toBeTruthy();
  await ui.rerender(<TasksPanel {...props} context={{ projectId: 'other', sessionId: 's2' }} />);
  await fireEvent.press(ui.getByLabelText('Project · 1'));
  expect(ui.getByText('+ New Session')).toBeTruthy();
  expect(ui.queryByText('↳ This Session')).toBeNull();
});
it('shows where an assigned task went instead of offering to assign it again', async () => {
  jest.mocked(useTasks).mockReturnValue({
    tasks: [
      { ...task, id: 'mine', title: 'Already here', projectId: 'p', sessionId: 's' },
      { ...task, id: 'theirs', title: 'Elsewhere', projectId: 'p', sessionId: 'other' },
    ],
    pending: [],
    conflicts: [],
  });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  expect(ui.getByText(/in this session/)).toBeTruthy();
  expect(ui.queryByText(/New Session/)).toBeNull();
  expect(ui.queryByText(/This Session/)).toBeNull();
  expect(ui.getAllByText('↳ Open session')).toHaveLength(1);
});
it('separates agent steps and includes completed steps in the current session', async () => {
  jest.mocked(useTasks).mockReturnValue({
    tasks: [
      {
        ...task,
        id: 'step1',
        title: 'Rotate tokens',
        origin: 'agent',
        projectId: 'p',
        sessionId: 's',
        status: 'done',
      },
      {
        ...task,
        id: 'step2',
        title: 'Rate-limit login',
        origin: 'agent',
        projectId: 'p',
        sessionId: 's',
      },
      {
        ...task,
        id: 'elsewhere',
        title: 'Other session step',
        origin: 'agent',
        projectId: 'p',
        sessionId: 'x',
      },
    ],
    pending: [],
    conflicts: [],
  });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  // Nothing of the agent's shows in the operator's list; the section is shut.
  expect(ui.queryByText('Rate-limit login')).toBeNull();
  await fireEvent.press(ui.getByLabelText('Agent'));
  expect(ui.getByText('Rotate tokens')).toBeTruthy();
  expect(ui.getByText('Rate-limit login')).toBeTruthy();
  expect(ui.queryByText('Other session step')).toBeNull();
  expect(ui.queryByText(/New Session/)).toBeNull();
  // Agent steps use the same revealable actions as user tasks.
  expect(
    ui
      .getAllByTestId('task-file-actions')
      .every((row) => row.props.actionProps.moveLabel === 'Move to my tasks'),
  ).toBe(true);
  expect(ui.getAllByTestId('task-file-actions')).toHaveLength(2);
  expect(ui.queryByLabelText('Step actions')).toBeNull();
  expect(ui.queryByLabelText('Session · 1')).toBeNull();
  expect(ui.getAllByText('1/2')).toHaveLength(2);
  await ui.rerender(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 'x' }} />);
  expect(ui.getByText('Other session step')).toBeTruthy();
  expect(ui.queryByText('Rotate tokens')).toBeNull();
  expect(ui.queryByText('Rate-limit login')).toBeNull();
  expect(ui.getAllByText('0/1')).toHaveLength(2);
  await ui.rerender(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 'empty' }} />);
  expect(ui.queryByText('Other session step')).toBeNull();
  expect(ui.queryByText('This session')).toBeNull();
  expect(ui.getByText('0/0')).toBeTruthy();
  await ui.rerender(<TasksPanel {...props} />);
  expect(ui.queryByLabelText('Agent')).toBeNull();
  expect(ui.getByLabelText('Mine').props.accessibilityState.selected).toBe(true);
  expect(ui.queryByLabelText('Session · 1')).toBeNull();
  expect(ui.queryByLabelText('Session · 2')).toBeNull();
  expect(ui.queryByText('Other session step')).toBeNull();
  expect(ui.queryByText('Rotate tokens')).toBeNull();
  expect(ui.queryByText('Rate-limit login')).toBeNull();
});
it('edits the text in place and saves it when the field is left', async () => {
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  jest.mocked(patchTask).mockResolvedValue(undefined as never);
  const ui = await render(<TasksPanel {...props} />);
  const field = ui.getByDisplayValue('General outcome');
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, '  Sharper outcome ');
  expect(patchTask).not.toHaveBeenCalled();
  await fireEvent(field, 'blur');
  expect(patchTask).toHaveBeenCalledWith(task, { title: 'Sharper outcome' });
  // Emptying the field restores the text instead of saving nothing.
  jest.mocked(patchTask).mockClear();
  jest.mocked(removeTask).mockClear();
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, '   ');
  await fireEvent(field, 'blur');
  expect(patchTask).not.toHaveBeenCalled();
  expect(ui.getByDisplayValue('General outcome')).toBeTruthy();
});
it('keeps steps of ended sessions out of the operator list', async () => {
  jest.mocked(useTasks).mockReturnValue({
    tasks: [
      { ...task, id: 'mine', title: 'My capture', projectId: 'p' },
      {
        ...task,
        id: 'orphan',
        title: 'Orphaned step',
        origin: 'agent',
        projectId: 'p',
        status: 'in_progress',
      },
    ],
    pending: [],
    conflicts: [],
  });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  expect(ui.getByDisplayValue('My capture')).toBeTruthy();
  // Their session is gone, so they were dropped server-side; never list them.
  expect(ui.queryByText('Orphaned step')).toBeNull();
});

it('does not overwrite a concurrent title on blur without typing', async () => {
  jest.mocked(patchTask).mockClear();
  jest.mocked(removeTask).mockClear();
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  await fireEvent(ui.getByLabelText('Task text'), 'focus');
  jest.mocked(useTasks).mockReturnValue({
    tasks: [{ ...task, title: 'Remote edit', revision: 2 }],
    pending: [],
    conflicts: [],
  });
  await ui.rerender(<TasksPanel {...props} />);
  await fireEvent(ui.getByLabelText('Task text'), 'blur');
  expect(patchTask).not.toHaveBeenCalled();
  expect(ui.getByDisplayValue('Remote edit')).toBeTruthy();
});
it('uses the revision at focus when saving across a concurrent edit', async () => {
  jest.mocked(patchTask).mockClear().mockResolvedValue(undefined);
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  await fireEvent(ui.getByLabelText('Task text'), 'focus');
  await fireEvent.changeText(ui.getByLabelText('Task text'), 'My edit');
  jest.mocked(useTasks).mockReturnValue({
    tasks: [{ ...task, title: 'Remote edit', revision: 2 }],
    pending: [],
    conflicts: [],
  });
  await ui.rerender(<TasksPanel {...props} />);
  await fireEvent(ui.getByLabelText('Task text'), 'blur');
  expect(patchTask).toHaveBeenCalledWith(task, { title: 'My edit' });
});

it('keeps a new draft when an earlier save fails', async () => {
  let rejectSave!: (error: Error) => void;
  jest.mocked(patchTask).mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectSave = reject;
    }),
  );
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  const field = ui.getByLabelText('Task text');
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, 'First edit');
  await fireEvent(field, 'blur');
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, 'New draft');
  await act(async () => {
    rejectSave(new Error('Offline'));
  });
  expect(ui.getByDisplayValue('New draft')).toBeTruthy();
});

it('starts legacy tasks collapsed when a project is current and removes empty copy', async () => {
  jest.mocked(useTasks).mockReturnValue({
    tasks: [task, { ...task, id: 'p-task', title: 'Project task', projectId: 'p' }],
    pending: [],
    conflicts: [],
  });
  const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
  expect(ui.queryByDisplayValue(task.title)).toBeNull();
  await fireEvent.press(ui.getByLabelText('Assign to project · 1'));
  expect(ui.getByDisplayValue(task.title)).toBeTruthy();
  expect(ui.queryByText(/Nothing.*here|Nothing captured/)).toBeNull();
});
it('remembers Agent across reopening and falls back from unavailable Issues', async () => {
  jest.mocked(useTasks).mockReturnValue({ tasks: [], pending: [], conflicts: [] });
  const sessionContext = { projectId: 'p', sessionId: 's' };
  let ui = await render(<TasksPanel {...props} context={sessionContext} />);
  await fireEvent.press(ui.getByLabelText('Agent'));
  expect(saveTaskPreferences).toHaveBeenCalledWith({ tab: 'agent' });
  await ui.unmount();
  ui = await render(<TasksPanel {...props} context={sessionContext} />);
  expect(ui.getByLabelText('Agent').props.accessibilityState.selected).toBe(true);
  await ui.rerender(<TasksPanel {...props} />);
  expect(ui.queryByLabelText('Agent')).toBeNull();
  expect(ui.getByLabelText('Mine').props.accessibilityState.selected).toBe(true);
  await ui.unmount();
  await saveTaskPreferences({ tab: 'issues' });
  ui = await render(<TasksPanel {...props} />);
  expect(ui.getByLabelText('Mine').props.accessibilityState.selected).toBe(true);
  expect(ui.queryByLabelText('GitHub Issues')).toBeNull();
});
it('shows GitHub Issues only for a connected project and hides Mine while selected', async () => {
  jest
    .mocked(useTasks)
    .mockReturnValue({ tasks: [{ ...task, projectId: 'p' }], pending: [], conflicts: [] });
  jest.mocked(createVerityClient).mockReturnValue({
    listProjectIssues: jest.fn(async () => [
      {
        id: 'default:p',
        name: 'acme/app',
        kind: 'github',
        owner: 'acme',
        repo: 'app',
        isDefault: true,
        status: 'ok',
        viewerLogin: 'me',
        issues: [],
      },
    ]),
    listSessions: jest.fn(async () => []),
  } as unknown as NonNullable<ReturnType<typeof createVerityClient>>);
  const ui = await render(
    <TasksPanel
      {...props}
      projects={[{ id: 'p', owner: 'acme', repo: 'app', kind: 'github' } as never]}
      context={{ projectId: 'p', sessionId: 's' }}
    />,
  );
  await act(async () => {});
  await fireEvent.press(ui.getByLabelText('GitHub Issues'));
  expect(ui.queryByDisplayValue(task.title)).toBeNull();
  expect(ui.getByText('Assigned to me')).toBeTruthy();
  await ui.rerender(<TasksPanel {...props} />);
  expect(ui.queryByLabelText('GitHub Issues')).toBeNull();
  expect(ui.getByLabelText('Mine').props.accessibilityState.selected).toBe(true);
  jest.mocked(createVerityClient).mockReturnValue(null);
});

it('selects a project outside a session and remembers it for capture', async () => {
  jest
    .mocked(useTasks)
    .mockReturnValue({ tasks: [{ ...task, projectId: 'p' }], pending: [], conflicts: [] });
  const ui = await render(
    <TasksPanel
      {...props}
      projects={[
        {
          id: 'p',
          owner: '',
          repo: 'Project',
          kind: 'local',
          containerName: 'p',
          imageRef: null,
          state: 'active',
          provisionError: null,
          createdAt: '',
          updatedAt: '',
        },
      ]}
    />,
  );
  expect(ui.queryByDisplayValue(task.title)).toBeNull();
  await act(async () => await fireEvent.press(ui.getAllByText('Project')[0]!));
  expect(ui.getByDisplayValue(task.title)).toBeTruthy();
  expect(saveTaskPreferences).toHaveBeenCalledWith({ projectId: 'p' });
  expect(ui.queryByText('General')).toBeNull();
});

it('keeps the full description behind an accessible expandable control', async () => {
  const detail = 'The complete original spoken request with all its context.';
  jest
    .mocked(useTasks)
    .mockReturnValue({ tasks: [{ ...task, detail }], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  expect(ui.queryByText(detail)).toBeNull();
  await fireEvent.press(ui.getByText('Show description'));
  expect(ui.getByText(detail)).toBeTruthy();
  expect(
    ui.getByRole('button', { name: 'Hide description' }).props.accessibilityState.expanded,
  ).toBe(true);
  await fireEvent.press(ui.getByText('Hide description'));
  expect(ui.queryByText(detail)).toBeNull();
});

it.each(['pending', 'failed'] as const)(
  'shows only the original description while title generation is %s',
  async (titleGenerationStatus) => {
    const detail = 'Please make the spoken tasks easier to read while preserving all the details.';
    jest.mocked(useTasks).mockReturnValue({
      tasks: [{ ...task, title: 'Internal fallback', detail, titleGenerationStatus }],
      pending: [],
      conflicts: [],
    });
    const ui = await render(<TasksPanel {...props} />);
    expect(ui.getByDisplayValue(detail)).toBeTruthy();
    expect(ui.queryByDisplayValue('Internal fallback')).toBeNull();
    expect(ui.queryByText('Show description')).toBeNull();
    jest.mocked(useTasks).mockReturnValue({
      tasks: [{ ...task, title: 'Improve spoken tasks', detail, titleGenerationStatus: 'ready' }],
      pending: [],
      conflicts: [],
    });
    await ui.rerender(<TasksPanel {...props} />);
    expect(ui.getByDisplayValue('Improve spoken tasks')).toBeTruthy();
    expect(ui.queryByDisplayValue(detail)).toBeNull();
    await fireEvent.press(ui.getByText('Show description'));
    expect(ui.getByText(detail)).toBeTruthy();
  },
);

it('preserves a focused description edit when generation switches to a title', async () => {
  const detail = 'Please improve spoken task capture and preserve every detail.';
  const pendingTask = {
    ...task,
    title: 'Internal fallback',
    detail,
    titleGenerationStatus: 'pending' as const,
  };
  jest.mocked(useTasks).mockReturnValue({ tasks: [pendingTask], pending: [], conflicts: [] });
  jest.mocked(patchTask).mockResolvedValue(undefined as never);
  const ui = await render(<TasksPanel {...props} />);
  await fireEvent(ui.getByLabelText('Task text'), 'focus');
  await fireEvent.changeText(ui.getByLabelText('Task text'), 'Edited description');
  const readyTask = {
    ...pendingTask,
    title: 'Improve spoken capture',
    titleGenerationStatus: 'ready' as const,
  };
  jest.mocked(useTasks).mockReturnValue({ tasks: [readyTask], pending: [], conflicts: [] });
  await ui.rerender(<TasksPanel {...props} />);
  expect(ui.getByDisplayValue(readyTask.title)).toBeTruthy();
  expect(patchTask).toHaveBeenCalledWith(pendingTask, { detail: 'Edited description' });
  jest.mocked(patchTask).mockClear();
  jest.mocked(removeTask).mockClear();
  await fireEvent(ui.getByLabelText('Task text'), 'focus');
  await fireEvent.changeText(ui.getByLabelText('Task text'), 'Better title');
  await fireEvent(ui.getByLabelText('Task text'), 'blur');
  expect(patchTask).toHaveBeenCalledWith(readyTask, { title: 'Better title' });
});

it('confirms a revealed Delete before deleting a task, and retains completion', async () => {
  jest.useFakeTimers();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.mocked(removeTask).mockReset().mockResolvedValue(undefined);
  jest.mocked(patchTask).mockResolvedValue(undefined);
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  try {
    const ui = await render(<TasksPanel {...props} />);
    await act(async () => {});
    await act(async () => await fireEvent.press(ui.getByLabelText('Complete task')));
    expect(patchTask).toHaveBeenCalledWith(task, { status: 'done' });
    await act(() => ui.getByTestId('task-file-actions').props.actionProps.onDelete());
    await act(() => jest.advanceTimersByTime(350));
    expect(removeTask).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith('Delete task?', task.title, expect.any(Array));
    await act(async () =>
      alert.mock.calls
        .at(-1)?.[2]
        ?.find((button) => button.text === 'Delete')
        ?.onPress?.(),
    );
    expect(removeTask).toHaveBeenCalledWith(task.id);
  } finally {
    alert.mockRestore();
    jest.useRealTimers();
  }
});

it('drops agent steps through the same reveal gesture without deleting task records', async () => {
  jest.useFakeTimers();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const step = { ...task, origin: 'agent' as const, projectId: 'p', sessionId: 's' };
  jest.mocked(removeTask).mockReset();
  jest.mocked(patchTask).mockResolvedValue(undefined);
  jest.mocked(useTasks).mockReturnValue({ tasks: [step], pending: [], conflicts: [] });
  try {
    const ui = await render(<TasksPanel {...props} context={{ projectId: 'p', sessionId: 's' }} />);
    await act(async () => {});
    await fireEvent.press(ui.getByLabelText('Agent'));
    const actions = ui.getByTestId('task-file-actions');
    expect(actions.props.actionProps.deleteLabel).toBe('Drop step');
    await act(() => actions.props.actionProps.onDelete());
    await act(() => jest.advanceTimersByTime(350));
    expect(patchTask).not.toHaveBeenCalled();
    await act(async () =>
      alert.mock.calls
        .at(-1)?.[2]
        ?.find((button) => button.text === 'Drop')
        ?.onPress?.(),
    );
    expect(patchTask).toHaveBeenCalledWith(step, { status: 'dropped' });
    expect(removeTask).not.toHaveBeenCalled();
  } finally {
    alert.mockRestore();
    jest.useRealTimers();
  }
});

it('reveals only Move and Delete, with completion kept on the dot', async () => {
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  await act(async () => {});
  const actions = ui.getByTestId('task-file-actions');
  expect(actions.props.actionProps.onMenu).toBeUndefined();
  expect(ui.queryByLabelText('Task actions')).toBeNull();
  expect(ui.queryByText('Mark done')).toBeNull();
  expect(ui.getByLabelText('Complete task')).toBeTruthy();
  await act(() => actions.props.actionProps.onMove());
  expect(ui.getByText('Move to')).toBeTruthy();
});

it('mounts task gestures inside the modal gesture root', async () => {
  jest.mocked(useTasks).mockReturnValue({ tasks: [task], pending: [], conflicts: [] });
  const ui = await render(<TasksPanel {...props} />);
  const root = ui.getByTestId('task-gesture-root');
  expect(root.queryAll((node) => node.props.testID === 'task-file-actions')).not.toHaveLength(0);
});
