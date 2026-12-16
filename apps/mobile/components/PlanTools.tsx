import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Button } from './ui';

export function PlanTools({
  markdown,
  revision,
  full,
  onToggle,
}: {
  markdown: string;
  revision: number | undefined;
  full: boolean;
  onToggle(): void;
}) {
  const [result, setResult] = useState<boolean>();
  const request = useRef(0);
  useEffect(() => {
    setResult(undefined);
    return () => {
      request.current++;
    };
  }, [markdown, revision]);
  useEffect(() => {
    if (result === undefined) return;
    const timeout = setTimeout(() => setResult(undefined), 3000);
    return () => clearTimeout(timeout);
  }, [result]);

  const copy = async () => {
    const id = ++request.current;
    setResult(undefined);
    // On the web a denied write can resolve to false instead of throwing.
    const copied = await Clipboard.setStringAsync(markdown).catch(() => false);
    if (id !== request.current) return;
    setResult(copied);
    if (Platform.OS === 'ios')
      AccessibilityInfo.announceForAccessibility(copied ? 'Plan copied' : 'Copy failed');
  };

  return (
    <View style={styles.tools}>
      <Button
        variant="text"
        size="small"
        icon="file-text"
        label={full ? 'Hide full plan' : 'Full plan'}
        accessibilityLabel={full ? 'Hide full plan' : 'Show full plan'}
        onPress={onToggle}
      />
      <View accessibilityLiveRegion="polite">
        <Button
          variant="text"
          size="small"
          icon={result === true ? 'check' : result === false ? 'alert-circle' : 'copy'}
          label={result === true ? 'Plan copied' : result === false ? 'Copy failed' : 'Copy plan'}
          accessibilityLabel="Copy plan"
          accessibilityHint="Copies the entire plan as Markdown."
          onPress={() => void copy()}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  tools: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.spacing.md,
  },
}));
