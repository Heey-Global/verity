import type { MockupSpec } from '../types';
import FailedCI from './ci';
import RunningCode from './code';
import Released from './released';
import ReviewAfterFailedCI from './review-after-failed-ci';
import ReviewBesideCI from './review-beside-ci';

export const sessionProgressDetailsSpec: MockupSpec = {
  id: 'session-progress-details',
  title: 'Session progress details',
  screens: {
    code: { title: 'Export filters', Component: RunningCode },
    ci: { title: 'Export filters', Component: FailedCI },
    'review-beside-ci': { title: 'Export filters', Component: ReviewBesideCI },
    'review-after-failed-ci': { title: 'Export filters', Component: ReviewAfterFailedCI },
    released: { title: 'Export filters', Component: Released },
  },
};
