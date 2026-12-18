jest.mock('./client', () => ({ createVerityClient: () => null }));

import { projectFromTitle } from './useMeetingKnowledge';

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
