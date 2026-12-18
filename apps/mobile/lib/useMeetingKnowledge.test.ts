const mockKnowledge = { choices: jest.fn(), setProject: jest.fn() };
jest.mock('./client', () => ({
  createVerityClient: () => ({ meetingKnowledge: mockKnowledge }),
}));

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { VerityApiError } from '@verity/mobile';

import { projectFromTitle, useMeetingKnowledge } from './useMeetingKnowledge';

const projects = [
  { projectId: 'p1', name: 'team/verity' },
  { projectId: 'p2', name: 'team/deep-ocr' },
  { projectId: 'p3', name: 'other/ui' },
];

// A guess from the calendar entry must never pick one of two candidates at random.
test('preselects the project a meeting title names, and only an unambiguous one', () => {
  expect(projectFromTitle(projects, 'Verity roadmap review')).toEqual(projects[0]);
  expect(projectFromTitle(projects, 'deep-ocr: release')).toEqual(projects[1]);
  expect(projectFromTitle(projects, 'Verity and deep-ocr sync')).toBeNull();
  // Too short to be told apart from ordinary words.
  expect(projectFromTitle(projects, 'UI review')).toBeNull();
  expect(projectFromTitle(projects, 'Weekly')).toBeNull();
});

async function startedMeeting() {
  mockKnowledge.choices.mockResolvedValue({ fixed: null, projects });
  const hook = await renderHook(() => useMeetingKnowledge('assistant', 'Verity roadmap review'));
  await waitFor(() => expect(hook.result.current.project).toEqual(projects[0]));
  return hook;
}

// A meeting must not show a project it is not answering from.
test.each([400, 401, 403, 422])(
  'reports at once a binding refused with %i, without retrying it',
  async (status) => {
    mockKnowledge.setProject.mockReset().mockRejectedValue(new VerityApiError(status, 'refused'));
    const { result } = await startedMeeting();
    await act(async () => result.current.bind('m1'));
    await waitFor(() =>
      expect(result.current.unbound).toEqual({ meetingId: 'm1', project: 'team/verity' }),
    );
    expect(mockKnowledge.setProject).toHaveBeenCalledTimes(1);
    expect(result.current.problem('m1')).toBe(
      'Answering without project knowledge · team/verity could not be used.',
    );
    expect(result.current.problem('m2')).toBeNull();
  },
);

test('waits for a meeting the server does not have yet and then binds it', async () => {
  mockKnowledge.setProject
    .mockReset()
    .mockRejectedValueOnce(new VerityApiError(404, 'meeting not found'))
    .mockResolvedValue({ projectId: 'p1', name: 'team/verity' });
  jest.useFakeTimers();
  try {
    const { result } = await startedMeeting();
    await act(async () => result.current.bind('m1'));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_500);
    });
    expect(mockKnowledge.setProject).toHaveBeenLastCalledWith('assistant', 'm1', 'p1');
    expect(mockKnowledge.setProject).toHaveBeenCalledTimes(2);
    expect(result.current.unbound).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

test('lets a newer bind replace a refused one', async () => {
  mockKnowledge.setProject
    .mockReset()
    .mockRejectedValueOnce(new VerityApiError(403, 'no access'))
    .mockResolvedValue({ projectId: 'p1', name: 'team/verity' });
  const { result } = await startedMeeting();
  await act(async () => result.current.bind('m1'));
  await waitFor(() => expect(result.current.unbound?.meetingId).toBe('m1'));
  await act(async () => result.current.bind('m2'));
  expect(result.current.unbound).toBeNull();
  expect(result.current.problem('m1')).toBeNull();
});

test('keeps waiting for a meeting the server does not have yet instead of giving up', async () => {
  mockKnowledge.setProject.mockReset().mockRejectedValue(new VerityApiError(404, 'not found'));
  jest.useFakeTimers();
  try {
    const { result, unmount } = await startedMeeting();
    await act(async () => result.current.bind('m1'));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(mockKnowledge.setProject.mock.calls.length).toBeGreaterThan(8);
    expect(result.current.unbound).toBeNull();
    // Closing the screen ends the wait.
    await unmount();
    const calls = mockKnowledge.setProject.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(mockKnowledge.setProject.mock.calls.length).toBeLessThanOrEqual(calls + 1);
  } finally {
    jest.useRealTimers();
  }
});
