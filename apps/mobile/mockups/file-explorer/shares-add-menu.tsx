import { FileActionMenu } from '../../components/files/FileActionMenu';
import { ignore, SessionExplorer, SHARE_PRODUCTION, SHARE_ROOT, sessionTabs } from './parts';

/** With write access the + opens the same "Add files" as Code and the Wiki. */
export default function SharesAddMenuMockup() {
  return (
    <SessionExplorer
      tabs={sessionTabs('shares')}
      root={SHARE_ROOT}
      segments={['Production']}
      entries={SHARE_PRODUCTION}
      overlay={
        <FileActionMenu
          title="Add files"
          onDismiss={ignore}
          actions={[
            { key: 'create', label: 'New Markdown file…', icon: 'file-plus', onPress: ignore },
            { key: 'folder', label: 'New folder…', icon: 'folder-plus', onPress: ignore },
            { key: 'upload', label: 'Upload files…', icon: 'upload', onPress: ignore },
          ]}
        />
      }
    />
  );
}
