import type { MockupSpec } from '../types';
import FailedCI from './ci';
import RunningCode from './code';
import Released from './released';

export const sessionProgressDetailsSpec: MockupSpec = {
  id: 'session-progress-details',
  title: 'Session progress details',
  screens: {
    code: { title: 'Export filters', Component: RunningCode },
    ci: { title: 'Export filters', Component: FailedCI },
    released: { title: 'Export filters', Component: Released },
  },
};
