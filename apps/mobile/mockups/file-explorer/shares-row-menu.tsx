import { FileActionMenu } from '../../components/files/FileActionMenu';
import {
  FILE_ACTIONS,
  ignore,
  SessionExplorer,
  SHARE_PRODUCTION,
  SHARE_ROOT,
  sessionTabs,
} from './parts';

/** With write access a row's menu is the one Code and the Wiki show. */
export default function SharesRowMenuMockup() {
  return (
    <SessionExplorer
      tabs={sessionTabs('shares')}
      root={SHARE_ROOT}
      segments={['Production']}
      entries={SHARE_PRODUCTION}
      overlay={
        <FileActionMenu
          title="run-of-show.md"
          onDismiss={ignore}
          actions={[
            ...FILE_ACTIONS.map((action) => ({ ...action, onPress: ignore })),
            {
              key: 'delete',
              label: 'Delete…',
              icon: 'trash-2',
              destructive: true,
              onPress: ignore,
            },
          ]}
        />
      }
    />
  );
}
