// What the Wiki asks people to look at: how maintenance is doing, edit
// conflicts that can now be resolved, the count on the project page and the
// card for a proposal made in chat.
//
// The failures worth guarding are quiet: maintenance that never runs with no
// one able to see it, a conflict that can only be opened as a folder, a decision
// that is sent without the version that was shown, and a count that keeps
// proposals out of sight.
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => ({
  __esModule: true,
  default: ({ children }: { children: import('react').ReactNode }) => children,
}));
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import type { VerityClient, WikiCatalog } from '@verity/mobile';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';

import { KnowledgeScreen } from '../components/knowledge/KnowledgeBrowser';
import { invalidateWikiCatalog } from '../components/knowledge/useWikiCatalog';
import { useWikiToReview } from '../components/knowledge/useWikiToReview';
import { WikiProposalToolCard } from '../components/knowledge/WikiProposalToolCard';
import { mockCreateVerityClient, mockPush, resetSettingsHarness } from './support/settingsHarness';

const PROJECT = { kind: 'project', projectId: 'p' } as const;
const today = new Date().toISOString();
const CONFLICT = 'c'.repeat(24);

const catalog: WikiCatalog = {
  pages: [
    {
      path: 'insights/contract.md',
      title: 'Deadline contract',
      summary: 'How long a request waits.',
      modifiedAt: today,
      links: [],
      linkedFrom: [],
    },
  ],
  index: {
    path: 'insights/index.md',
    modifiedAt: today,
    overview: 'The project in short.',
    topics: [],
  },
  decisions: [],
  review: [
    {
      kind: 'edit_conflict',
      path: 'insights/contract.md',
      conflict: `insights/Conflicts/${CONFLICT}`,
    },
  ],
  truncated: false,
};

const conflict = {
  id: CONFLICT,
  path: 'contract.md',
  current: { content: 'Intro.\n\nWaits 10 minutes.', version: 'v-current' },
  proposed: 'Intro.\n\nWaits 15 minutes.',
  deletion: false,
  binary: false,
  sessionId: 's-1',
  createdAt: today,
};

function client(extra: Record<string, unknown> = {}) {
  const value = {
    getProjectWiki: jest.fn().mockResolvedValue(catalog),
    listWikiProposals: jest.fn().mockResolvedValue([]),
    getWikiMaintenance: jest.fn().mockResolvedValue({
      lastRunAt: null,
      open: 12,
      waitingReason: 'busy',
      waitingSince: today,
    }),
    getWikiConflict: jest.fn().mockResolvedValue(conflict),
    resolveWikiConflict: jest.fn().mockResolvedValue(undefined),
    ...extra,
  };
  mockCreateVerityClient.mockReturnValue(value as unknown as VerityClient);
  return value;
}

beforeEach(() => {
  resetSettingsHarness();
  invalidateWikiCatalog('p');
});

it('says under To review that maintenance never ran and why it waits', async () => {
  client();
  await render(<KnowledgeScreen scope={PROJECT} folder="insights" />);
  expect(await screen.findByText('Wiki maintenance')).toBeTruthy();
  expect(
    screen.getByText('No run yet · 12 new occasions · waits while agents are working'),
  ).toBeTruthy();
  // The status is not something to decide, so it does not count.
  expect(screen.getByText('To review · 1')).toBeTruthy();
});

it('opens an edit conflict for resolving instead of as a folder', async () => {
  client();
  await render(<KnowledgeScreen scope={PROJECT} folder="insights" />);
  await fireEvent.press(await screen.findByText('Edit conflict'));
  expect(mockPush).toHaveBeenCalledWith(
    expect.objectContaining({ params: expect.objectContaining({ conflict: CONFLICT }) }),
  );
});

it('shows both versions and resolves with the version that was shown', async () => {
  const value = client();
  await render(<KnowledgeScreen scope={PROJECT} conflict={CONFLICT} />);
  expect(await screen.findByText('Waits 10 minutes.')).toBeTruthy();
  expect(screen.getByText('Waits 15 minutes.')).toBeTruthy();
  expect(screen.getByText('Current')).toBeTruthy();
  expect(screen.getByText('Proposed')).toBeTruthy();
  await fireEvent.press(screen.getByText('Use proposed'));
  await act(async () => {});
  expect(value.resolveWikiConflict).toHaveBeenCalledWith('p', CONFLICT, 'proposed', 'v-current');
});

it('offers deleting the page for a proposed deletion', async () => {
  const value = client({
    getWikiConflict: jest.fn().mockResolvedValue({ ...conflict, proposed: null, deletion: true }),
  });
  await render(<KnowledgeScreen scope={PROJECT} conflict={CONFLICT} />);
  expect(await screen.findByText('The session deleted this page.')).toBeTruthy();
  await fireEvent.press(screen.getByText('Keep current'));
  await act(async () => {});
  expect(value.resolveWikiConflict).toHaveBeenCalledWith('p', CONFLICT, 'current', 'v-current');
  expect(screen.queryByText('Delete page')).toBeTruthy();
});

it('shows someone without manage the conflict with nothing to decide', async () => {
  client();
  await render(<KnowledgeScreen scope={{ ...PROJECT, readOnly: true }} conflict={CONFLICT} />);
  expect(await screen.findByText('Waits 15 minutes.')).toBeTruthy();
  expect(screen.getByText('Project managers decide which version the page keeps.')).toBeTruthy();
  expect(screen.queryByText('Use proposed')).toBeNull();
  expect(screen.queryByText('Keep current')).toBeNull();
});

it('counts what To review lists, for the project page', async () => {
  const value = client({
    listWikiProposals: jest.fn().mockResolvedValue([
      { id: 'a', changes: [{ status: 'pending' }] },
      { id: 'b', changes: [{ status: 'applied' }] },
      { id: 'c', changes: [{ status: 'pending' }, { status: 'rejected' }] },
    ]),
  });
  const { result } = await renderHook(() => useWikiToReview(value as unknown as VerityClient, 'p'));
  await act(async () => {});
  // Two proposals with pending pages and the one conflict, as To review lists them.
  expect(result.current).toBe(3);
});

it('opens a proposal made in chat for review', async () => {
  await render(
    <WikiProposalToolCard
      view={{ proposalId: 'p-1', projectId: 'p', title: 'Device pairing', pages: 1 }}
    />,
  );
  expect(screen.getByText('Device pairing · 1 page to review')).toBeTruthy();
  await fireEvent.press(screen.getByText('Review'));
  expect(mockPush).toHaveBeenCalledWith(
    expect.objectContaining({ params: expect.objectContaining({ id: 'p', proposal: 'p-1' }) }),
  );
});

it('sends a conflict it cannot show both sides of to Files instead of a dead end', async () => {
  const value = client({
    getWikiConflict: jest
      .fn()
      .mockResolvedValue({ ...conflict, proposed: null, binary: true, current: null }),
  });
  await render(<KnowledgeScreen scope={PROJECT} conflict={CONFLICT} />);
  expect(
    await screen.findByText(
      'This file is not text or too large to compare here. Compare both versions in Files.',
    ),
  ).toBeTruthy();
  expect(screen.queryByText('Keep current')).toBeNull();
  await fireEvent.press(screen.getByText('Open in Files'));
  expect(mockPush).toHaveBeenCalledWith(
    expect.objectContaining({
      params: expect.objectContaining({ folder: `insights/Conflicts/${CONFLICT}` }),
    }),
  );
  expect(value.resolveWikiConflict).not.toHaveBeenCalled();
});

it('keeps on screen why a decision was refused while the conflict is read again', async () => {
  // A page edited meanwhile is refused on purpose; without the message the tap
  // looks like it did nothing.
  client({
    resolveWikiConflict: jest
      .fn()
      .mockRejectedValue(new Error('The page changed since the conflict was opened. Reload.')),
  });
  await render(<KnowledgeScreen scope={PROJECT} conflict={CONFLICT} />);
  await fireEvent.press(await screen.findByText('Keep current'));
  await act(async () => {});
  expect(
    await screen.findByText('The page changed since the conflict was opened. Reload.'),
  ).toBeTruthy();
});
