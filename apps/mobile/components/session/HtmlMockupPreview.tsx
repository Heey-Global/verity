import { Platform } from 'react-native';
import WebView from 'react-native-webview';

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
  const { html, onError } = useMockupPreviewDocument(sessionId, attachment);
  if (typeof html !== 'string') return <MockupPreviewStatus loading={html === undefined} />;

  return (
    <WebView
      accessibilityLabel={`${name} mockup`}
      source={{ html, baseUrl: 'about:blank' }}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={({ url }) => url === 'about:blank'}
      onError={onError}
      onContentProcessDidTerminate={onError}
      onRenderProcessGone={onError}
      javaScriptEnabled={false}
      scrollEnabled={interactive}
      showsVerticalScrollIndicator={interactive}
      showsHorizontalScrollIndicator={interactive}
      pointerEvents={interactive ? 'auto' : 'none'}
      domStorageEnabled={false}
      // Android's incognito mode clears the process-wide WebView cookie jar.
      incognito={Platform.OS === 'ios'}
      cacheEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never"
      geolocationEnabled={false}
      mediaCapturePermissionGrantType="deny"
      mediaPlaybackRequiresUserAction
      allowsAirPlayForMediaPlayback={false}
      allowsLinkPreview={false}
    />
  );
}
