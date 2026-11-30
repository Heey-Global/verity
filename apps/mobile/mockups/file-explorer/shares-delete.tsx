import { ConfirmSheet } from '../../components/ui';
import { ignore, SessionExplorer, SHARE_PRODUCTION, SHARE_ROOT, sessionTabs } from './parts';

/** Delete asks in the words Code and the Wiki use: a share has no trash. */
export default function SharesDeleteMockup() {
  return (
    <SessionExplorer
      tabs={sessionTabs('shares')}
      root={SHARE_ROOT}
      segments={['Production']}
      entries={SHARE_PRODUCTION}
      overlay={
        <ConfirmSheet
          visible
          destructive
          title="Delete file?"
          message={'run-of-show.md\n\nThis permanently removes the selected files.'}
          confirmLabel="Delete"
          onConfirm={ignore}
          onCancel={ignore}
        />
      }
    />
  );
}
