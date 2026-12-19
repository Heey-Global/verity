import type { MockupSpec } from '../types';
import DeleteConfirmation from './delete-confirmation';

export const projectDeleteSpec: MockupSpec = {
  id: 'project-delete',
  title: 'Delete projects for good',
  screens: {
    'delete-confirmation': { title: 'Delete project', Component: DeleteConfirmation },
  },
};
