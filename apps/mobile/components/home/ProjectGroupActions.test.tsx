import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ProjectRecord } from '@verity/mobile';

import type { SessionProjectGroup } from '../../lib/projectGroups';
import { ProjectGroupActions } from './ProjectGroupActions';

// `Link asChild` hands its label to the button it wraps.
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  return {
    Link: ({ children, href: _href, asChild: _asChild, ...rest }: Record<string, unknown>) =>
      cloneElement(children as React.ReactElement, rest),
    router: { push: jest.fn() },
  };
});

// Each button on a project's Home row calls a route with its own right
// (ADR 0023 §1); one the server refuses fails only after the member pressed it.

const STUCK_UPDATE: NonNullable<ProjectRecord['sandboxUpdate']> = {
  state: 'available',
  kind: 'normal',
  category: 'software',
  reason: null,
  current: null,
  target: null,
  currentVersion: '1.22.1',
  currentRevision: null,
  targetVersion: '2.9.2',
  targetRevision: null,
  selfRepair: 'stalled',
  turnBlocked: false,
  blockedBy: [],
  lastRepairFailure: null,
};

function project(viewer?: Partial<NonNullable<ProjectRecord['viewer']>>): ProjectRecord {
  return {
    id: 'p1',
    kind: 'local',
    owner: '',
    repo: '',
    containerName: 'dev-p1',
    imageRef: null,
    state: 'failed',
    provisionError: 'Image pull failed',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sandboxUpdate: STUCK_UPDATE,
    ...(viewer
      ? {
          viewer: {
            canExecute: false,
            canCode: false,
            canManage: false,
            isAdministrator: false,
            canDelete: false,
            ...viewer,
          },
        }
      : {}),
  } as ProjectRecord;
}

function renderActions(record: ProjectRecord, administrator: boolean | undefined) {
  const handlers = {
    onRepairProject: jest.fn(),
    onUpdateProject: jest.fn(),
    onNewSession: jest.fn(),
  };
  const group: SessionProjectGroup = {
    id: record.id,
    title: 'Field Notes',
    subtitle: '',
    portLinks: [],
    project: record,
    sessions: [],
  };
  render(
    <ProjectGroupActions
      group={group}
      hidden={false}
      needsRepair
      controlPlane={false}
      administrator={administrator}
      {...handlers}
    />,
  );
  return handlers;
}

const button = (name: string) => screen.queryByRole('button', { name });

it('offers a reader of the project neither a new session, a repair nor the update', () => {
  renderActions(project({}), false);
  expect(button('Start new session in Field Notes')).toBeNull();
  expect(button('Repair Field Notes')).toBeNull();
  expect(button('Sandbox update stuck for Field Notes')).toBeNull();
  // Settings stay reachable: they show what the member may read.
  expect(screen.getByLabelText('Open project settings for Field Notes')).toBeTruthy();
});

it('lets a member who runs sessions start one, without repairing the sandbox', () => {
  const { onNewSession } = renderActions(project({ canExecute: true }), false);
  fireEvent.press(button('Start new session in Field Notes')!);
  expect(onNewSession).toHaveBeenCalledTimes(1);
  expect(button('Repair Field Notes')).toBeNull();
});

it('lets a project manager repair the sandbox but leaves updating it to an administrator', () => {
  const { onRepairProject } = renderActions(project({ canExecute: true, canManage: true }), false);
  fireEvent.press(button('Repair Field Notes')!);
  expect(onRepairProject).toHaveBeenCalledWith('p1');
  expect(button('Sandbox update stuck for Field Notes')).toBeNull();
});

it('offers an administrator every action, as does a server that sends no rights', () => {
  renderActions(
    project({ canExecute: true, canCode: true, canManage: true, isAdministrator: true }),
    true,
  );
  expect(button('Start new session in Field Notes')).toBeTruthy();
  expect(button('Repair Field Notes')).toBeTruthy();
  expect(button('Sandbox update stuck for Field Notes')).toBeTruthy();
  screen.unmount();
  renderActions(project(), undefined);
  expect(button('Start new session in Field Notes')).toBeTruthy();
  expect(button('Sandbox update stuck for Field Notes')).toBeTruthy();
});
