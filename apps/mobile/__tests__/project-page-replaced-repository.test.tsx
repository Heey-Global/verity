import { queryNativeHosts } from './support/nativeHosts';
// The project page of the new design (components/project/ProjectPage.tsx) and the
// `/project/[id]` route that chooses between it and the project settings.
//
// What is worth guarding: the switch decides which world a project link opens,
// and a device with the preview on must not land on the old one while its
// choice loads; Now shows exactly what waits on the operator in this project,
// answers it through the same performer as Home and leaves a dismissed item
// out; All marks every session the same way; Knowledge moves off the settings
// index only with the switch and opens from the page's Content.
jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => ({
  ...require('./support/settingsHarness').expoRouterMock(),
  Redirect: ({ href }: { href: unknown }) => {
    require('./support/settingsHarness').mockReplace(href);
    return null;
  },
}));
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('expo-crypto', () => ({ randomUUID: () => 'reply-1' }));
jest.mock('../lib/voiceShortcut', () => ({ dispatchVerityShortcut: jest.fn() }));
jest.mock('../lib/taskPreferences', () => ({ useTaskPreferences: () => ({ enabled: true }) }));
jest.mock('../lib/tasksStore', () => ({
  taskAccountScope: () => null,
  useTasks: () => ({ tasks: [], pending: [], conflicts: [] }),
  useTaskView: () => undefined,
}));
const mockDesign = { value: true as boolean | undefined };
const mockWide = { value: false };
jest.mock('../lib/sessionLayout', () => ({
  sessionLayout: () => ({ wide: mockWide.value, sidebarWidth: 320 }),
}));
jest.mock('../lib/homePreferences', () => ({
  useNewDesign: () => mockDesign.value === true,
  useNewDesignChoice: () => mockDesign.value,
}));

import type { SessionSummary, VerityClient } from '@verity/mobile';
import { render, screen, within } from '@testing-library/react-native';

import { ProjectPage } from '../components/project/ProjectPage';
import { makeClient, makeDetail } from './support/projectHarness';
import {
  mockCreateVerityClient,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

function clientWith(sessions: SessionSummary[], extra: Record<string, unknown> = {}) {
  const detail = makeDetail({ dopplerConfig: 'dev' });
  const client = makeClient({ detail: { ...detail, sessions } }) as unknown as Record<
    string,
    unknown
  >;
  Object.assign(client, {
    decidePermission: jest.fn(),
    listHttpMcpConnections: jest.fn().mockResolvedValue([]),
    listProjectMcpBindings: jest.fn().mockResolvedValue([]),
    listProjectDriveFolders: jest.fn().mockResolvedValue([]),
    listConnections: jest.fn().mockResolvedValue({ connections: [] }),
    listProjectKnowledgeFiles: jest
      .fn()
      .mockResolvedValue({ root: 'project', path: '', entries: [], truncated: false }),
    getProjectWiki: jest.fn().mockResolvedValue(null),
    setSessionInboxDismissed: jest.fn(async (_id: string, key: string, dismissed: boolean) =>
      dismissed ? [key] : [],
    ),
    setProjectInboxDismissed: jest.fn(async () => [] as string[]),
    deleteSession: jest.fn().mockResolvedValue({ sessionId: 'deleted' }),
    setSessionSeen: jest.fn().mockResolvedValue({}),
    setSessionFavorite: jest.fn().mockResolvedValue({}),
    ...extra,
  });
  return client as unknown as VerityClient & Record<string, jest.Mock>;
}

beforeEach(() => {
  mockDesign.value = true;
  mockWide.value = false;
  setSearchParams({ id: 'p/1' });
});

afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

describe('project page', () => {
  // The question appears only while the server waits for it; without it the
  // recreated repository would stay empty and the old history would never move.
  it('asks under Needs you what to do with a recreated, empty repository', async () => {
    const get = jest
      .fn()
      .mockResolvedValue({ repository: 'heey-global/verity', awaitingDecision: true });
    const client = clientWith([], {
      getProject: jest.fn().mockResolvedValue(makeDetail()),
      replacedRepository: { get, decide: jest.fn() },
    });
    mockCreateVerityClient.mockReturnValue(client);
    await render(<ProjectPage client={client} projectId="p/1" onOpenSession={jest.fn()} />);
    const needs = within(await screen.findByTestId('work-needs-you'));
    expect(await needs.findByText('heey-global/verity was recreated on GitHub')).toBeTruthy();
    expect(needs.getByText('Needs you · 1')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('p/1');
  });
});
