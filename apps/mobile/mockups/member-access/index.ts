import type { MockupSpec } from '../types';
import DefaultModel from './default-model';
import GitHubAccount from './github-account';
import GitHubConnected from './github-connected';
import Home from './home';
import SettingsWithCode from './settings-with-code';
import SettingsWithoutCode from './settings-without-code';

/** What an invited team member sees of a shared project, by their rights (ADR 0023). */
export const memberAccessSpec: MockupSpec = {
  id: 'member-access',
  title: 'Shared projects as a team member',
  screens: {
    home: { title: 'Verity', Component: Home },
    'settings-without-code': { title: 'Project settings', Component: SettingsWithoutCode },
    'settings-with-code': { title: 'Project settings', Component: SettingsWithCode },
    'default-model': { title: 'Agents', Component: DefaultModel },
    'github-account': { title: 'GitHub account', Component: GitHubAccount },
    'github-connected': { title: 'GitHub account', Component: GitHubConnected },
  },
};
