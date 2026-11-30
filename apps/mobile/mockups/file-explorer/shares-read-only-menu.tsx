import { FileActionMenu } from '../../components/files/FileActionMenu';
import {
  ignore,
  SessionExplorer,
  SessionHeader,
  SHARE_REFERENCE,
  SHARE_ROOT,
  sessionTabs,
} from './parts';

/**
 * Read only, as a read-only Drive: the + is disabled, rows have no swipe
 * Delete and the menu keeps only what reads.
 */
export default function SharesReadOnlyMenuMockup() {
  return (
    <SessionExplorer
      tabs={sessionTabs('shares')}
      root={SHARE_ROOT}
      segments={['Reference']}
      entries={SHARE_REFERENCE}
      header={<SessionHeader addDisabled addLabel="This network share folder is read-only" />}
      overlay={
        <FileActionMenu
          title="venue-guide.md"
          onDismiss={ignore}
          actions={[
            { key: 'open', label: 'Open', icon: 'file', onPress: ignore },
            { key: 'open-with', label: 'Open with another app', icon: 'share', onPress: ignore },
          ]}
        />
      }
    />
  );
}
