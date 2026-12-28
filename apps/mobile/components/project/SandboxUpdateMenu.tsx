import {
  sandboxUpdateProgress,
  usesDevcontainerImage,
  type ProjectRecord,
  type VerityClient,
} from '@verity/mobile';
import { router } from 'expo-router';
import { useState } from 'react';
import { View, Alert } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { projectAccess } from '../../lib/projectAccess';
import {
  Button,
  Card,
  CardHead,
  Group,
  IconButton,
  Row,
  SectionHeader,
  Sheet,
  Text,
  useConfirm,
} from '../ui';

/** The project tile stays quiet during an automatic update. Only opening
 * its controls reads names and the viewer-specific confirmation snapshot. */
export function SandboxUpdateMenu({
  project,
  client,
  title,
}: {
  project: ProjectRecord;
  client: VerityClient;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, sheet] = useConfirm();
  const flow = project.sandboxUpdate?.lifecycle;
  const progress = sandboxUpdateProgress(project.sandboxUpdate);
  const access = projectAccess(project.viewer);
  const live = flow && progress && ['building', 'queued', 'switching'].includes(flow.phase);
  const view = () => {
    setOpen(false);
    router.push({ pathname: '/project/[id]/settings/sandbox', params: { id: project.id } });
  };
  const changed = () =>
    Alert.alert('Sandbox changed', 'Open the sandbox to review its current activity.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'View sandbox', onPress: view },
    ]);
  const choose = async (rebuild: boolean) => {
    if (!flow || busy) return;
    setBusy(true);
    setOpen(false);
    try {
      const detail = await client.getProject(project.id);
      const current = detail.project.sandboxUpdate?.lifecycle;
      if (
        !current?.confirmation ||
        current.attemptId !== flow.attemptId ||
        current.phase !== flow.phase
      )
        return changed();
      const names = current.names?.join(', ');
      confirm({
        afterSheet: true,
        title: rebuild ? 'Start a fresh build?' : 'Pause sandbox?',
        destructive: true,
        message:
          (current.phase === 'queued'
            ? 'You’ll lose your place in the update queue. '
            : 'The current build will stop. ') +
          (names ? 'Affected activity: ' + names + '. ' : '') +
          (rebuild
            ? 'Running turns will stop. A new build will join the queue without using the cache. Previews may briefly go offline.'
            : 'Dev servers and previews will stop. Your files stay in place.'),
        confirmLabel: rebuild ? 'Rebuild' : 'Pause sandbox',
        onConfirm: () => {
          setBusy(true);
          const action = rebuild
            ? client.recreateProjectContainer(project.id, {
                overrideAttempt: current.attemptId,
                forceRebuild: true,
                confirmWarnings: true,
                interruptServices: true,
                waitForActivity: true,
                cancelTurns: current.blockers.includes('turn'),
                ...(current.confirmation ? { confirmation: current.confirmation } : {}),
              })
            : client.deprovisionProject(project.id, {
                overrideAttempt: current.attemptId,
                confirmation: current.confirmation!,
              });
          void action.catch(changed).finally(() => setBusy(false));
        },
      });
    } catch {
      changed();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {live ? (
        <>
          <IconButton
            icon="more-horizontal"
            accessibilityLabel={'Sandbox controls for ' + title}
            onPress={() => setOpen(true)}
            disabled={busy}
          />
          <Sheet visible={open} title={title} onClose={() => setOpen(false)}>
            <View style={styles.stack}>
              <SectionHeader title="Sandbox" flush />
              <Card stacked>
                <CardHead title={progress.title} subtitle={progress.detail} />
                <Button label="View update" variant="secondary" onPress={view} />
              </Card>
              {access.remove || access.administrator ? (
                <>
                  <SectionHeader title="Sandbox controls" flush />
                  <Text variant="bodySmall" tone="muted">
                    {flow.phase === 'switching'
                      ? 'Pause and Rebuild are available again after the switch.'
                      : 'Pause or Rebuild replaces this update after you confirm.'}{' '}
                    Repair is available when the update finishes.
                  </Text>
                  <View style={styles.actions}>
                    {access.remove ? (
                      <Button
                        label="Pause"
                        size="small"
                        disabled={flow.phase === 'switching'}
                        variant="secondary"
                        onPress={() => void choose(false)}
                      />
                    ) : null}
                    {access.manage ? (
                      <Button
                        label="Repair"
                        size="small"
                        variant="secondary"
                        disabled
                        onPress={view}
                      />
                    ) : null}
                    {access.administrator && usesDevcontainerImage(project.imageRef) ? (
                      <Button
                        label="Rebuild"
                        size="small"
                        disabled={flow.phase === 'switching'}
                        variant="secondary"
                        onPress={() => void choose(true)}
                      />
                    ) : null}
                  </View>
                </>
              ) : null}
              <Group>
                <Row
                  title="Project settings"
                  leading={{ icon: 'settings' }}
                  navigates
                  onPress={() => {
                    setOpen(false);
                    router.push({ pathname: '/project/[id]/settings', params: { id: project.id } });
                  }}
                />
              </Group>
            </View>
          </Sheet>
        </>
      ) : null}
      {sheet}
    </>
  );
}
const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing.md, padding: theme.spacing.lg },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
}));
