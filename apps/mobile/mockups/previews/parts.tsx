import { Stack } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../../components/Icon';
import { Card, Group, IconButton, Row, SectionHeader, Sheet, Text } from '../../components/ui';
import { Image } from '../../components/ui/Image';
import { PhoneSession } from '../session-progress-details/parts';

export const ignore = (): void => undefined;

/** One preview, the same in the chat and in the list: tapping it opens it, Share sits beside it. */
export function PreviewRow({
  name,
  detail,
  icon = 'globe',
}: {
  name: string;
  detail: string;
  icon?: IconName;
}) {
  return (
    <Row
      title={name}
      subtitle={detail}
      leading={{ icon }}
      onPress={ignore}
      action={<IconButton icon="share" accessibilityLabel={`Share ${name}`} onPress={ignore} />}
      accessibilityHint="Opens the preview"
    />
  );
}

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
          {above ?? (
            <Card flush>
              <View style={styles.flex}>
                <PreviewRow name="Shop" detail={detail} />
              </View>
            </Card>
          )}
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

/** The one Share dialog: the preview's local address, and its address on the internet. */
export function ShareSheet({ footer, children }: { footer: ReactNode; children: ReactNode }) {
  return (
    <OpenedShop
      overlay={
        <Sheet visible title="Share Shop" onClose={ignore} footer={footer}>
          <SheetContent>
            <SectionHeader title="Local network" />
            <Group>
              <Row
                title="verity.local:8104"
                action={
                  <IconButton
                    icon="copy"
                    accessibilityLabel="Copy local address"
                    onPress={ignore}
                  />
                }
              />
            </Group>
            <SectionHeader title="Internet" />
            {children}
          </SheetContent>
        </Sheet>
      }
    />
  );
}

export function ProblemContent({ children }: { children: ReactNode }) {
  return <View style={styles.problem}>{children}</View>;
}

export function SheetContent({ children }: { children: ReactNode }) {
  return <View style={styles.content}>{children}</View>;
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
  problem: {
    flex: 1,
    justifyContent: 'center',
    gap: theme.spacing.md,
    padding: theme.spacing.xl,
  },
  content: { gap: theme.spacing.md },
}));
