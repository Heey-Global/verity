import type { ReactNode } from 'react';
import { SandboxCard, type SandboxCardUpdate } from '../../components/settings/SandboxCard';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { ConfirmSheet, Row, StatusDot } from '../../components/ui';

const ignore = () => undefined;

type Activity = 'servers' | 'mixed';

const action = (label: string, busy = false): NonNullable<SandboxCardUpdate['action']> => ({
  label,
  below: true,
  onPress: ignore,
  loading: false,
  disabled: busy,
});

function RunningNow({ activity }: { activity: Activity }) {
  return (
    <SettingsGroup title="Running now">
      <SettingsListPanel>
        {activity === 'mixed' ? (
          <Row
            title="Improve navigation"
            subtitle="Session · Agent working"
            leading={{ icon: 'message-square' }}
            trailing={<StatusDot intent="transient" label="Working" />}
          />
        ) : null}
        <Row
          title="Website"
          subtitle="Dev server · Local and public preview"
          leading={{ icon: 'terminal' }}
          trailing={<StatusDot intent="ready" label="Running" />}
        />
        <Row
          title="API"
          subtitle="Dev server · Local preview"
          leading={{ icon: 'terminal' }}
          trailing={<StatusDot intent="ready" label="Running" />}
        />
      </SettingsListPanel>
    </SettingsGroup>
  );
}

/** Sample data only: the Sandbox page with one update state in its card. */
export function SandboxUpdate({
  update,
  activity,
  status = 'Running',
  hint,
  locked = false,
  children,
}: {
  update: SandboxCardUpdate;
  activity?: Activity;
  status?: string;
  /** Why the actions below behave differently while an update is under way. */
  hint?: string;
  locked?: boolean;
  children?: ReactNode;
}) {
  return (
    <SettingsScaffold title="Sandbox" detail state={{ error: undefined, saving: false }}>
      <SettingsGroup title="Website">
        <SandboxCard
          status={{ intent: status === 'Running' ? 'ready' : 'transient', label: status }}
          needsRepair={false}
          notices={[]}
          update={update}
          actions={[
            { label: 'Pause', icon: 'pause', onPress: ignore, disabled: locked },
            { label: 'Rebuild', icon: 'refresh-cw', onPress: ignore, disabled: locked },
          ]}
          progress={hint}
        />
      </SettingsGroup>
      {activity ? <RunningNow activity={activity} /> : null}
      {children}
    </SettingsScaffold>
  );
}

export const waitingForServers: SandboxCardUpdate = {
  title: 'Waiting for “Website” and “API”',
  detail:
    'The update starts tonight between 03:00 and 05:00 server time and restarts these dev servers.',
  action: action('Update now & restart dev servers'),
};

export const waitingForSession: SandboxCardUpdate = {
  title: 'Waiting for “Improve navigation”',
  detail:
    'An agent is working in this session and two dev servers are running. The update never interrupts a session on its own.',
  action: action('Stop & update now'),
};

export function Confirm({ title, message, label }: Record<'title' | 'message' | 'label', string>) {
  return (
    <ConfirmSheet
      visible
      destructive
      title={title}
      message={message}
      confirmLabel={label}
      onConfirm={ignore}
      onCancel={ignore}
    />
  );
}

export { action };
