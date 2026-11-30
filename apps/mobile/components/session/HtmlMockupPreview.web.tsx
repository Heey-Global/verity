import { useUnistyles } from 'react-native-unistyles';

import { MockupPreviewStatus, useMockupPreviewDocument } from './mockupPreviewDocument';

export function HtmlMockupPreview({
  sessionId,
  attachment,
  name,
  interactive = true,
}: {
  sessionId: string;
  attachment: string;
  name: string;
  /** False draws the screen like a picture: nothing scrolls or reacts to touch. */
  interactive?: boolean;
}) {
  const { html } = useMockupPreviewDocument(sessionId, attachment);
  const { theme } = useUnistyles();
  if (typeof html !== 'string') return <MockupPreviewStatus loading={html === undefined} />;

  return (
    <iframe
      title={`${name} mockup`}
      srcDoc={html}
      sandbox=""
      referrerPolicy="no-referrer"
      // A still picture: no scrollbars over the scaled screen.
      scrolling={interactive ? undefined : 'no'}
      style={{
        width: '100%',
        height: '100%',
        border: 0,
        backgroundColor: theme.colors.surface,
        pointerEvents: interactive ? 'auto' : 'none',
      }}
    />
  );
}
