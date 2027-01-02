import { useEffect, useRef, useState } from 'react';

import type { PreviewFrameProps } from './PreviewFrame.types';

export type { PreviewContent } from './PreviewFrame.types';

/** Only pages open inside the web app; apps and folders get a tab of their own. */
export function PreviewFrame({ content, name, client, sessionId, onFailed }: PreviewFrameProps) {
  const [url, setUrl] = useState<string>();
  const failed = useRef(onFailed);
  failed.current = onFailed;
  const previewId = content.type === 'page' ? content.previewId : undefined;
  useEffect(() => {
    if (previewId === undefined) return;
    let active = true;
    client
      .createPreviewPageUrl(sessionId, previewId)
      .then((address) => {
        if (active) setUrl(address);
      })
      .catch(() => {
        if (active) failed.current('the file could not be read');
      });
    return () => {
      active = false;
    };
  }, [client, previewId, sessionId]);
  if (url === undefined) return null;
  return (
    <iframe
      title={name}
      src={url}
      // Scripts without `allow-same-origin`: the page gets an origin of its own and
      // reaches neither the login nor the storage of the web app.
      sandbox="allow-scripts"
      allow=""
      referrerPolicy="no-referrer"
      style={{ flex: 1, width: '100%', border: 0, backgroundColor: 'white' }}
    />
  );
}
