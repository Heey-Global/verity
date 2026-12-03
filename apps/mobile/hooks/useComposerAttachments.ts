import type { AttachmentUpload } from '@verity/mobile';
import { useCallback, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';

import { MAX_ATTACHMENTS_PER_TURN } from '../components/composer/Composer';
import type { AttachAnchor } from '../lib/attachMenu';
import {
  attachRecentImages,
  captureImage,
  pickFiles,
  pickImagesFromLibrary,
  readDroppedAttachments,
} from '../lib/attachments';

type Pick = (remaining: number) => Promise<AttachmentUpload[]>;

/**
 * What a composer's plus offers: the attachments picked for the next message and
 * the add menu that picks them. A session chat and Verity's panel share it, so
 * picking, the per-message cap and the menu behave the same in both.
 */
export function useComposerAttachments() {
  // Picked but not yet sent, as raw base64. Cleared by the caller on send.
  const [attachments, setAttachments] = useState<AttachmentUpload[]>([]);
  const [attachingRecent, setAttachingRecent] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Screen position of the composer's plus, so the add menu docks to it.
  const [anchor, setAnchor] = useState<AttachAnchor | null>(null);
  // Merge a picker's result into `attachments`, capping at MAX_ATTACHMENTS_PER_TURN.
  // One read at a time: a second pick while one still loads would count against
  // a cap the first has not filled yet.
  const readPending = useRef(false);
  const performPick = useCallback(
    async (pick: Pick, cleanUpDrop = false) => {
      const busy = readPending.current;
      const remaining = busy ? 0 : Math.max(0, MAX_ATTACHMENTS_PER_TURN - attachments.length);
      if (busy)
        Alert.alert('Could not attach', 'Wait for the current attachments to finish loading.');
      if (remaining === 0 && !cleanUpDrop) return;
      if (!busy) readPending.current = true;
      try {
        const picked = await pick(remaining);
        if (picked.length > 0) setAttachments((current) => [...current, ...picked]);
      } catch (error) {
        Alert.alert('Could not attach', error instanceof Error ? error.message : String(error));
      } finally {
        if (!busy) readPending.current = false;
      }
    },
    [attachments.length],
  );
  // iOS can't present the native picker while the add menu is still animating
  // away, so on iOS the chosen picker waits for the menu's `onDismiss`
  // (`runPendingPick`). Android has no such collision — run it straight away.
  const pendingPick = useRef<Pick | null>(null);
  const choosePick = useCallback(
    (pick: Pick) => {
      setMenuOpen(false);
      if (Platform.OS === 'ios') pendingPick.current = pick;
      else void performPick(pick);
    },
    [performPick],
  );
  const runPendingPick = useCallback(() => {
    const pick = pendingPick.current;
    pendingPick.current = null;
    if (pick) void performPick(pick);
  }, [performPick]);
  const onCapturePhoto = useCallback(() => choosePick(() => captureImage()), [choosePick]);
  const onPickPhotos = useCallback(() => choosePick((r) => pickImagesFromLibrary(r)), [choosePick]);
  const onPickFiles = useCallback(() => choosePick((r) => pickFiles(r)), [choosePick]);
  const onAttachRecent = useCallback(
    (ids: readonly string[]) => {
      setMenuOpen(false);
      setAttachingRecent(true);
      void performPick((remaining) => attachRecentImages(ids, remaining)).finally(() =>
        setAttachingRecent(false),
      );
    },
    [performPick],
  );
  const onDropFiles = useCallback(
    (files: Parameters<typeof readDroppedAttachments>[0]) => {
      // Read even with zero slots so native temporary copies are removed.
      void performPick((remaining) => readDroppedAttachments(files, remaining), true);
    },
    [performPick],
  );
  const onDropRejected = useCallback((errors: string[]) => {
    if (errors.length > 0) Alert.alert('Could not attach', errors.join('\n'));
  }, []);
  const onAttach = useCallback((at: AttachAnchor) => {
    setAnchor(at);
    setMenuOpen(true);
  }, []);
  const onRemoveAttachment = useCallback((index: number) => {
    setAttachments((current) => current.filter((_, i) => i !== index));
  }, []);
  return {
    attachments,
    setAttachments,
    attachingRecent,
    menuOpen,
    setMenuOpen,
    anchor,
    performPick,
    runPendingPick,
    onCapturePhoto,
    onPickPhotos,
    onPickFiles,
    onAttachRecent,
    onDropFiles,
    onDropRejected,
    onAttach,
    onRemoveAttachment,
    /** How many more the add menu may attach; none while recent images load. */
    remaining: attachingRecent ? 0 : Math.max(0, MAX_ATTACHMENTS_PER_TURN - attachments.length),
  };
}
