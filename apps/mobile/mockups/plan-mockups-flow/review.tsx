import { Image, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Button, IconButton, StatusTag, Text } from '../../components/ui';
import { PageDots } from '../mockup-review/parts';
import { SAMPLE_CONTENT } from './parts';

const ignore = () => undefined;
const HOME = require('../mockup-review/assets/home.png') as number;

/**
 * The full-screen mockup review with one slim action row, so the screen keeps
 * the room: the two marks and "Implement plan", the one place the plan's code
 * begins. Marks are icon buttons (the head's tag names
 * the mark), the tally sits beside the page dots, and "End review without
 * building" moves into the More menu.
 */
export default function ReviewMockup() {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.sheet, { paddingTop: insets.top }]}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text variant="row" numberOfLines={1}>
            Home
          </Text>
          <Text variant="subtitle" numberOfLines={1}>
            {SAMPLE_CONTENT.title} · 1 of 3
          </Text>
        </View>
        <StatusTag intent="ready" label="Approved" />
        <IconButton icon="x" accessibilityLabel="Close review" onPress={ignore} />
      </View>
      <View style={styles.stage}>
        <Image
          source={HOME}
          style={styles.image}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          accessibilityLabel="Home mockup"
        />
      </View>
      <View style={styles.tally}>
        <PageDots count={3} index={0} />
        <Text variant="caption" tone="muted">
          2 approved · 1 discarded
        </Text>
      </View>
      <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, theme.spacing.sm) }]}>
        <IconButton icon="x" accessibilityLabel="Discard Home" onPress={ignore} />
        <IconButton icon="check" accessibilityLabel="Approve Home" active onPress={ignore} />
        <View style={styles.flex}>
          <Button label="Implement plan" icon="check" size="compact" fullWidth onPress={ignore} />
        </View>
        <IconButton
          icon="more-horizontal"
          accessibilityLabel="More review actions"
          onPress={ignore}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  sheet: { flex: 1, backgroundColor: theme.colors.background },
  flex: { flex: 1 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
  },
  stage: { flex: 1, paddingHorizontal: theme.spacing.lg },
  tally: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  image: {
    flex: 1,
    width: '100%',
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingTop: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
}));
