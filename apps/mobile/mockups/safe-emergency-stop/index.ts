import type { MockupSpec } from '../types';
import Browser from './browser';
import ProjectSettings from './project-settings';
import ResumeConfirm from './resume-confirm';
import ResumeNoDevice from './resume-no-device';
import Running from './running';
import StopConfirm from './stop-confirm';
import StoppedCanary from './stopped-canary';
import StoppedCanaryShared from './stopped-canary-shared';
import StoppedManual from './stopped-manual';

export const safeEmergencyStopSpec: MockupSpec = {
  id: 'safe-emergency-stop',
  title: 'Secret emergency stop',
  screens: {
    running: { title: 'Secrets, not stopped', Component: Running },
    'stop-confirm': { title: 'Confirm stop', Component: StopConfirm },
    'stopped-manual': { title: 'Stopped by a person', Component: StoppedManual },
    'stopped-canary': { title: 'Stopped by a canary', Component: StoppedCanary },
    'stopped-canary-shared': { title: 'Canary in a shared secret', Component: StoppedCanaryShared },
    'resume-confirm': { title: 'Confirm resume', Component: ResumeConfirm },
    'resume-no-device': { title: 'No approving device', Component: ResumeNoDevice },
    'project-settings': { title: 'Project settings', Component: ProjectSettings },
    browser: { title: 'In a browser', Component: Browser },
  },
};
