import { SessionExplorer, SessionHeader, sessionTabs } from './parts';

/**
 * The Network shares tab: one row per folder linked to the project that the
 * person may read, with their own level as its detail, like Drive's links.
 * The + waits until a folder is open; folders without access are not listed.
 */
export default function SharesOverviewMockup() {
  return (
    <SessionExplorer
      tabs={sessionTabs('shares')}
      root={{ label: 'Network shares', icon: 'server' }}
      header={<SessionHeader addDisabled addLabel="Open a folder to add files" />}
      entries={[
        { name: 'Production', folder: true, meta: 'NAS · Read & write', noMenu: true },
        { name: 'Reference', folder: true, meta: 'NAS · Read only', noMenu: true },
      ]}
    />
  );
}
