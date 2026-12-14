import type { SessionFileRoot } from '@verity/mobile';
import type { ImageSource } from 'expo-image';
import { useMemo } from 'react';

import { usePinnedImageSource } from '../../hooks/useAttachmentImageSource';
import { fileNameFromPath } from '../../lib/fileSelection';
import { ImageLightbox } from '../ImageLightbox';

export function SessionFileImageViewer({
  path,
  root,
  sessionFileImageSource,
  onClose,
  onUnavailable,
}: {
  path: string;
  root: SessionFileRoot;
  sessionFileImageSource: (path: string, root: SessionFileRoot) => ImageSource | undefined;
  onClose: () => void;
  onUnavailable: () => void;
}) {
  const immediate = useMemo(
    () => sessionFileImageSource(path, root),
    [sessionFileImageSource, path, root],
  );
  const source = usePinnedImageSource(immediate, `session-file-${root}-${path}`, onUnavailable);
  if (source === undefined) return null;
  return (
    <ImageLightbox
      source={source}
      label={fileNameFromPath(path)}
      onClose={onClose}
      onError={onUnavailable}
    />
  );
}
