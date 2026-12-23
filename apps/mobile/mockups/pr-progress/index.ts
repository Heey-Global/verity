import type { MockupSpec } from '../types';
import PullRequestProgressMockup from './states';

export const prProgressSpec: MockupSpec = {
  id: 'pr-progress',
  title: 'Pull request progress',
  screens: { states: { title: 'Progress states', Component: PullRequestProgressMockup } },
};
