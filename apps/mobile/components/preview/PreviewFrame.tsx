import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import WebView from 'react-native-webview';

import type { PreviewFrameProps } from './PreviewFrame.types';

export type { PreviewContent } from './PreviewFrame.types';

const WEB = /^https?:/iu;

/** A page runs cut off from everything; an app is a website like in a browser. */
export function PreviewFrame({ content, name, client, sessionId, onFailed }: PreviewFrameProps) {
  const [document, setDocument] = useState<string>();
  const failed = useRef(onFailed);
  failed.current = onFailed;
  const previewId = content.type === 'page' ? content.previewId : undefined;
  useEffect(() => {
    if (previewId === undefined) return;
    let active = true;
    client
      .getPreviewPage(sessionId, previewId)
      .then((html) => {
        if (active) setDocument(html);
      })
      .catch(() => {
        if (active) failed.current('the file could not be read');
      });
    return () => {
      active = false;
    };
  }, [client, previewId, sessionId]);

  const shared = {
    accessibilityLabel: name,
    style: styles.frame,
    onContentProcessDidTerminate: () => onFailed('the page used too much memory'),
    onRenderProcessGone: () => onFailed('the page used too much memory'),
    allowFileAccess: false,
    allowFileAccessFromFileURLs: false,
    allowUniversalAccessFromFileURLs: false,
    geolocationEnabled: false,
    allowsInlineMediaPlayback: true,
    mediaPlaybackRequiresUserAction: true,
  } as const;
  if (content.type === 'page') {
    if (document === undefined) return <View style={styles.frame} />;
    return (
      <WebView<unknown>
        {...shared}
        testID="preview-page"
        // The Server puts the policy that allows no network first in the document. An
        // opaque origin of its own and no `onMessage` leave nothing of Verity in reach.
        source={{ html: document, baseUrl: 'about:blank' }}
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url === 'about:srcdoc'}
        javaScriptEnabled
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows
        onOpenWindow={() => undefined}
        domStorageEnabled={false}
        // Android's incognito mode clears the process-wide WebView cookie jar.
        incognito={Platform.OS === 'ios'}
        cacheEnabled={false}
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        mixedContentMode="never"
        mediaCapturePermissionGrantType="deny"
      />
    );
  }
  const origin = new URL(content.url).origin;
  return (
    <WebView<unknown>
      {...shared}
      testID="preview-app"
      source={{ uri: content.url }}
      originWhitelist={['*']}
      javaScriptEnabled
      domStorageEnabled
      allowsBackForwardNavigationGestures
      pullToRefreshEnabled
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
        // What an app embeds stays in it; where it leads away opens in the browser.
        if (isTopFrame === false || url.startsWith('about:')) return true;
        if (WEB.test(url) && new URL(url).origin === origin) return true;
        // A script can lead away without a tap, so it must not reach other apps or Verity itself.
        if (WEB.test(url)) void Linking.openURL(url).catch(() => undefined);
        return false;
      }}
      onError={() => onFailed('it did not answer')}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  frame: { flex: 1, backgroundColor: theme.colors.background },
}));
