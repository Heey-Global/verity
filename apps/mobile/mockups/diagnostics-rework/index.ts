import type { MockupSpec } from '../types';
import ConnectionTest from './connection-test';
import Overview from './overview';
import RecordActive from './record-active';
import ReportStart from './report-start';
import SupportReport from './support-report';

/**
 * Settings › Diagnostics rebuilt for people with a problem: one connection
 * test and one way to report a problem, recording first when it only happens
 * sometimes; statuses stay on
 * the screens that manage them. Sample content only; nothing here talks to a server.
 */
export const diagnosticsReworkSpec: MockupSpec = {
  id: 'diagnostics-rework',
  title: 'Diagnostics rework',
  screens: {
    overview: { title: 'Diagnostics', Component: Overview },
    'connection-test': { title: 'Diagnostics', Component: ConnectionTest },
    'support-report': { title: 'Your report', Component: SupportReport },
    'report-start': { title: 'Diagnostics', Component: ReportStart },
    'record-active': { title: 'Diagnostics', Component: RecordActive },
  },
};
