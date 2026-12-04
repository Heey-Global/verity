import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { restartIntoUpdate } from '../lib/automaticUpdates';
import { crashRecordFor, saveCaughtCrash, shareCrash, type CrashRecord } from '../lib/lastCrash';
import { Button, Text } from './ui';

type State = { record: CrashRecord | null };

/**
 * The outermost error boundary. Without it, a render error anywhere in the app
 * reaches React Native's fatal handler and a release build aborts with no
 * trace of what failed. Here the error is kept (Settings › Diagnostics) and the
 * app offers a restart instead. It wraps the navigator, so the failing route is
 * still current after "Try again"; a deterministic error throws again there,
 * and only the restart, which starts from Home, is a sure way out.
 *
 * It sits outside every provider, so the fallback relies on nothing but the
 * theme: no safe area, navigation or server state.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { record: null };

  static getDerivedStateFromError(caught: unknown): State {
    return { record: crashRecordFor(caught, 'render') };
  }

  override componentDidCatch(caught: unknown, info: ErrorInfo): void {
    const record = crashRecordFor(caught, 'render', info.componentStack ?? null);
    saveCaughtCrash(record);
    this.setState({ record });
  }

  override render(): ReactNode {
    const { record } = this.state;
    if (record === null) return this.props.children;
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <Text variant="title">Something went wrong</Text>
        <Text variant="subtitle">
          Verity hit an error and could not continue. Restart the app to carry on. The details are
          kept under Settings › Diagnostics.
        </Text>
        <View style={styles.message}>
          <Text variant="code" selectable>
            {`${record.name}: ${record.message}`}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button
            label="Restart app"
            // Without a reloadable bundle (development, web) fall back to a retry.
            onPress={() => void restartIntoUpdate().catch(() => this.setState({ record: null }))}
          />
          <Button
            label="Share details"
            variant="secondary"
            onPress={() => void shareCrash(record).catch(() => undefined)}
          />
          <Button
            label="Try again"
            variant="text"
            onPress={() => this.setState({ record: null })}
          />
        </View>
      </ScrollView>
    );
  }
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.colors.background },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: theme.spacing.lg,
    paddingHorizontal: theme.spacing.xl,
    paddingVertical: theme.spacing.xxxl,
  },
  message: {
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surface,
  },
  actions: { gap: theme.spacing.sm },
}));
