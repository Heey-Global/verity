import { SandboxCard } from '../../components/settings/SandboxCard';
import { SettingsScaffold, SettingsGroup } from '../../components/settings/SettingsChrome';
import { ConfirmSheet, Text, Group } from '../../components/ui';
import { Disclosure } from '../../components/ui/Disclosure';
const ignore = () => undefined;
const phases = {
  scheduled: [
    'Update scheduled',
    'Tonight · Verity will wait until the project is idle.',
    'Update now',
  ],
  waiting: [
    'Waiting for “Deploy staging” to finish',
    'The update starts automatically when this session finishes.',
    'Stop & update now',
  ],
  queued: ['Queued · 3 of 5', 'Two builds are ahead of yours. You can keep working.'],
  building: [
    'Building new version',
    'Installing dependencies · 6 min elapsed · about 4 min left. You can keep working.',
  ],
  switching: [
    'Switching to new version',
    'The sandbox is restarting. This usually takes about a minute.',
  ],
  updated: ['Updated to v4.135.2', 'Today at 08:15 · The sandbox is ready.'],
  failed: [
    'Update failed',
    'The new image couldn’t be built. Your current sandbox is still running.',
    'Retry update',
  ],
};
export function Sandbox({
  phase,
  override,
  confirm = false,
  expanded = false,
}: {
  phase: keyof typeof phases;
  override?: 'pause' | 'rebuild';
  confirm?: boolean;
  expanded?: boolean;
}) {
  const [title, detail, label] = phases[phase];
  const switching = phase === 'switching';
  const pause = override === 'pause';
  return (
    <SettingsScaffold title="Sandbox" detail state={{ error: undefined, saving: false }}>
      <SettingsGroup title="K8s">
        <SandboxCard
          status={
            switching
              ? { intent: 'transient', label: 'Switching' }
              : { intent: 'ready', label: 'Running' }
          }
          needsRepair={false}
          notices={[]}
          update={{
            title,
            detail,
            action: label
              ? { label, below: true, onPress: ignore, disabled: false, loading: false }
              : undefined,
          }}
          actions={[
            { label: 'Pause', icon: 'pause', onPress: ignore },
            { label: 'Rebuild', icon: 'refresh-cw', onPress: ignore },
          ]}
          progress={
            switching
              ? 'Choose Pause or Rebuild now. It will take effect as soon as the switch finishes.'
              : phase === 'building' || phase === 'queued'
                ? 'Pause or Rebuild replaces this update after you confirm.'
                : undefined
          }
        />
      </SettingsGroup>
      {phase === 'failed' ? (
        <Group>
          <Disclosure title="Technical details" expanded={expanded}>
            <Text variant="footnote" tone="muted">
              08:12 · Build step 4 of 7 · Package download timed out after three attempts. The
              switch never started.
            </Text>
          </Disclosure>
        </Group>
      ) : null}
      {override ? (
        <ConfirmSheet
          visible
          destructive
          title={pause ? 'Pause sandbox?' : 'Start a fresh build?'}
          message={
            pause
              ? 'You’ll lose your place in the update queue. The “Dashboard” dev server and its preview will stop. The sandbox stays paused until you start it again.'
              : 'This stops the current build after 6 minutes of work. A new build will join the queue and start from scratch without using the cache.'
          }
          confirmLabel={pause ? 'Pause sandbox' : 'Rebuild'}
          onCancel={ignore}
          onConfirm={ignore}
        />
      ) : null}
      {confirm ? (
        <ConfirmSheet
          visible
          title="Stop & update now?"
          message="This stops the current turn in “Deploy staging”. Its response may be incomplete. The “Dashboard” dev server and its preview will briefly go offline during the restart. Cancel to keep the automatic update scheduled."
          confirmLabel="Stop & update now"
          destructive
          onConfirm={ignore}
          onCancel={ignore}
        />
      ) : null}
    </SettingsScaffold>
  );
}
