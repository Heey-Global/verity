// The one destructive project action, shared by the settings index that offers
// it. Kept out of the screen so the confirmation wording and the navigation
// after a successful delete are decided once.
import {
  VerityApiError,
  projectDisplayName,
  type ProjectRecord,
  type VerityClient,
} from '@verity/mobile';
import { router } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { useConfirm } from '../components/ui';

/**
 * Asks with the app's confirmation sheet and a warning badge, then deletes. The
 * sheet is returned for the screen to render once.
 */
export function useDeleteProject(
  client: VerityClient,
  onError: (message: string | undefined) => void,
): [deleting: boolean, remove: (project: ProjectRecord) => void, sheet: ReactNode] {
  const [deleting, setDeleting] = useState(false);
  const [confirm, sheet] = useConfirm();
  const remove = useCallback(
    (target: ProjectRecord) => {
      if (deleting) return;
      confirm({
        title: `Delete ${projectDisplayName(target)}?`,
        message: 'Sessions, knowledge, secrets and settings are permanently deleted.',
        confirmLabel: 'Delete',
        destructive: true,
        icon: 'alert-triangle',
        onConfirm: async () => {
          setDeleting(true);
          onError(undefined);
          try {
            await client.deleteProject(target.id);
          } catch (caught) {
            onError(caught instanceof VerityApiError ? caught.message : 'Could not delete project');
            return;
          } finally {
            setDeleting(false);
          }
          // `dismissTo`, not `replace`: the settings routes were pushed on top of
          // the project and the home the operator came from, so replacing them
          // with `/` would leave two home screens stacked — and the second
          // renders a back button to the first, the nonsensical "‹ Verity" on the
          // overview. Popping returns to the home already below (which refetches
          // on focus, so the deleted project is gone from it either way); with no
          // home below — a cold deep link — it falls back to replacing this route.
          router.dismissTo('/');
        },
      });
    },
    [client, confirm, deleting, onError],
  );
  return [deleting, remove, sheet];
}
