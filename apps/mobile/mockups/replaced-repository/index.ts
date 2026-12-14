import type { MockupSpec } from '../types';
import Decision from './decision';

export const replacedRepositorySpec: MockupSpec = {
  id: 'replaced-repository',
  title: 'Repository recreated on GitHub',
  screens: {
    decision: { title: 'Sellfast', Component: Decision },
  },
};
