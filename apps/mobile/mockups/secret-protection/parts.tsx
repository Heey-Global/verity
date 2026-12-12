import { UsageChoice } from '../../components/settings/SafeSecretParts';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, ConfirmSheet, Row, ToggleRow } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

/** Project settings › Secrets › one secret, as it is today plus the Protection section. */
export function ProtectedSecretPage({
  protectedOn,
  browser = false,
}: {
  protectedOn: boolean;
  browser?: boolean;
}) {
  return (
    <SettingsScaffold
      title="ATTENDEE_API_KEY"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Delete secret" variant="destructive" fullWidth onPress={ignore} />}
    >
      <SettingsGroup title="Value">
        <SettingsListPanel>
          <Row leading={{ icon: 'clock' }} title="Changed Dec 3, 2026" subtitle="Version 2" />
          <SettingsNavRow
            icon="edit-2"
            title="Replace value"
            {...(protectedOn ? { subtitle: 'Confirm the new version with Face ID' } : {})}
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup
        title="Protection"
        description={
          browser
            ? 'Turn protection on or off in the Verity app on a device that approves secrets.'
            : 'Each use and each new value needs Face ID on a device that approves secrets.'
        }
      >
        <SettingsListPanel>
          <ToggleRow
            leading={{ icon: 'shield' }}
            title="Approve every use on a device"
            subtitle={protectedOn ? 'On · the Safe checks the signature' : 'Off'}
            value={protectedOn}
            disabled={browser}
            onValueChange={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup
        title="Destinations"
        description="Hosts that can receive this secret over HTTPS."
      >
        <SettingsListPanel>
          <Row leading={{ icon: 'globe' }} title="events.example.com" />
          <SettingsNavRow icon="plus" title="Add destination" onPress={ignore} />
        </SettingsListPanel>
      </SettingsGroup>
      <UsageChoice selected="code" disabled={false} onSelect={ignore} />
    </SettingsScaffold>
  );
}

export function ProtectionConfirm({ turnOn }: { turnOn: boolean }) {
  return (
    <>
      <ProtectedSecretPage protectedOn={!turnOn} />
      <ConfirmSheet
        visible
        title={turnOn ? 'Protect ATTENDEE_API_KEY?' : 'Remove protection from ATTENDEE_API_KEY?'}
        message={
          turnOn
            ? 'From now on, every use by an agent and every new value needs Face ID on a device that approves secrets. "Allow for this session" and "Allow for 30 days" no longer apply to it. You confirm this change with Face ID.'
            : 'Agents can then use it with an ordinary approval again, without a device signature. You confirm this change with Face ID.'
        }
        confirmLabel={turnOn ? 'Protect' : 'Remove'}
        destructive={!turnOn}
        onConfirm={ignore}
        onCancel={ignore}
      />
    </>
  );
}
