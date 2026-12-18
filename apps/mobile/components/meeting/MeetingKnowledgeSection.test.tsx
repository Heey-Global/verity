import { fireEvent, render, screen } from '@testing-library/react-native';

import type { MeetingKnowledge } from '../../lib/useMeetingKnowledge';
import { MeetingKnowledgeSection } from './MeetingKnowledgeSection';

const granted = [
  { projectId: 'p1', name: 'team/verity' },
  { projectId: 'p2', name: 'team/deep-ocr' },
];

function knowledge(overrides: Partial<MeetingKnowledge> = {}): MeetingKnowledge {
  return {
    choices: { fixed: null, projects: granted },
    project: granted[0]!,
    reason: 'calendar',
    choose: jest.fn(),
    bind: jest.fn(),
    unbound: null,
    problem: () => null,
    ...overrides,
  };
}

it('offers the granted projects and no project, and keeps the choice', async () => {
  const value = knowledge();
  await render(<MeetingKnowledgeSection knowledge={value} />);
  expect(screen.getByText('From the calendar entry')).toBeTruthy();
  await fireEvent.press(
    screen.getByLabelText('Knowledge from team/verity. Choose another project'),
  );
  await fireEvent.press(screen.getByText('team/deep-ocr'));
  expect(value.choose).toHaveBeenCalledWith('p2');
});

it('shows a project session’s own project without a choice', async () => {
  await render(
    <MeetingKnowledgeSection
      knowledge={knowledge({
        choices: { fixed: granted[1]!, projects: [] },
        project: granted[1]!,
        reason: 'session',
      })}
    />,
  );
  expect(screen.getByText('This session’s project')).toBeTruthy();
  expect(screen.queryByText(/Choose another project/)).toBeNull();
});

// Nothing to answer from: a row offering an empty list would only mislead.
it('is absent when the assistant may use no project', async () => {
  await render(
    <MeetingKnowledgeSection
      knowledge={knowledge({ choices: { fixed: null, projects: [] }, project: null })}
    />,
  );
  expect(screen.queryByText('Knowledge from')).toBeNull();
});
