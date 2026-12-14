import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Card, Row, StatusDot, Text } from '../../components/ui';
import { ignore, NetworkEvents, port, site } from './parts';

/** A port the host may use; the X removes just that port. */
function PortButton({ n, note }: { n: number; note?: string }) {
  return (
    <Button
      size="small"
      variant="secondary"
      icon="x"
      label={note ? `${port(n)} · ${note}` : port(n)}
      accessibilityLabel={`Remove ${port(n)}`}
      onPress={ignore}
    />
  );
}

function BlockHost({ host }: { host: string }) {
  return (
    <Button
      size="small"
      variant="destructive"
      label="Block"
      accessibilityLabel={`Block ${host}`}
      onPress={ignore}
    />
  );
}

export default function ProjectNetwork() {
  return (
    <SettingsScaffold title="Network" detail>
      <SettingsListPanel>
        <Row
          title="Protected"
          subtitle="This project only reaches hosts you allow"
          leading={{ icon: 'shield', intent: 'ready' }}
          trailing={<StatusDot intent="ready" label="On" />}
        />
      </SettingsListPanel>
      <SettingsGroup title="Waiting for you">
        <Card flush attention>
          <Row
            title="db.example.com"
            subtitle={`${port(5432)} · asked 2 minutes ago`}
            leading={{ icon: 'globe', intent: 'action' }}
            answers={
              <>
                <Button size="small" label="Always allow" onPress={ignore} />
                <Button size="small" variant="secondary" label="Allow for now" onPress={ignore} />
                <Button size="small" variant="destructive" label="Deny" onPress={ignore} />
              </>
            }
          />
        </Card>
      </SettingsGroup>
      <SettingsGroup title="Allowed hosts">
        <SettingsListPanel>
          <Row
            title="github.com"
            leading={{ icon: 'check', intent: 'ready' }}
            trailing={<BlockHost host="github.com" />}
            answers={
              <>
                <PortButton n={443} />
                <PortButton n={22} note="for now" />
              </>
            }
          />
          <Row
            title={site}
            leading={{ icon: 'check', intent: 'ready' }}
            trailing={<BlockHost host={site} />}
            answers={<PortButton n={443} />}
          />
        </SettingsListPanel>
        <Text variant="bodySmall" tone="muted">
          Tap a port to remove it. Block stops the whole host.
        </Text>
      </SettingsGroup>
      <SettingsGroup title="Blocked hosts">
        <SettingsListPanel>
          <Row
            title="uploads.example.com"
            subtitle={`${port(443)} · denied by you`}
            leading={{ icon: 'x', intent: 'needsSetup' }}
            trailing={<Button size="small" variant="secondary" label="Allow" onPress={ignore} />}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Activity">
        <SettingsListPanel>
          <NetworkEvents limit={3} />
        </SettingsListPanel>
        <Button variant="text" label="Show all in Logs" icon="arrow-right" onPress={ignore} />
      </SettingsGroup>
    </SettingsScaffold>
  );
}
