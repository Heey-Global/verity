import { Stack } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../../components/Icon';
import { PreviewCard } from '../../components/preview/PreviewRow';
import { Text } from '../../components/ui';
import { Image } from '../../components/ui/Image';
import { PhoneSession } from '../session-progress-details/parts';
import { SHOP } from './sample';

export const ignore = (): void => undefined;

/** The session with the preview the agent just made, above the composer. */
export function ShopSession({ above, detail = 'Website' }: { above?: ReactNode; detail?: string }) {
  return (
    <PhoneSession
      messages={[
        { from: 'user', text: 'Add a size filter to the product list.' },
        { from: 'agent', text: 'The product list now has a size filter. Have a look:' },
      ]}
      bar={
        <View style={styles.bar}>
          {above ?? <PreviewCard preview={SHOP} onOpen={ignore} onShare={ignore} />}
        </View>
      }
    />
  );
}

/** One control of the preview's bar; the frame around it draws the ground. */
function BarButton({ icon, label }: { icon: IconName; label: string }) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      onPress={ignore}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.barButton}
    >
      <Icon name={icon} size={20} color={theme.colors.text} />
    </Pressable>
  );
}

/** An opened preview: close, its name, Share, reload and the browser above whatever it shows. */
export function OpenedFrame({ title = 'Shop', children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.flex}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <View style={styles.title} pointerEvents="none">
          <Text variant="row" numberOfLines={1}>
            {title}
          </Text>
        </View>
        <View style={styles.controls}>
          <BarButton icon="x" label="Close preview" />
        </View>
        <View style={styles.controls}>
          <BarButton icon="share" label="Share" />
          <BarButton icon="rotate-cw" label="Reload" />
          {/* Safari's compass on Apple devices; a globe where the browser is another. */}
          <BarButton icon="compass" label="Open in browser" />
        </View>
      </View>
      {children}
    </View>
  );
}

/** What the agent built, filling the screen below the header. */
function AppPicture({ source, label }: { source: number; label: string }) {
  return (
    <View style={styles.flex}>
      <Image
        source={source}
        style={styles.app}
        contentFit="cover"
        contentPosition="top"
        accessibilityLabel={label}
      />
    </View>
  );
}

export function OpenedShop({ overlay }: { overlay?: ReactNode }) {
  return (
    <OpenedFrame>
      <AppPicture
        source={require('./assets/shop.png') as number}
        label="The running shop website"
      />
      {overlay}
    </OpenedFrame>
  );
}

export function OpenedApi() {
  return (
    <OpenedFrame title="Shop API">
      <AppPicture
        source={require('./assets/api.png') as number}
        label="The test page of the shop API"
      />
    </OpenedFrame>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1, minWidth: 0 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    backgroundColor: theme.colors.background,
  },
  title: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    // Clears the wider group on both sides, so the name stays centered.
    paddingHorizontal: 140,
  },
  controls: {
    flexDirection: 'row',
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  barButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  app: { width: '100%', height: '100%' },
  bar: { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.sm },
}));
