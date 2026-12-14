import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { StatusTag, Text } from '../../components/ui';
import { Fact, port, project, site } from './parts';

export default function AuditDetail() {
  return (
    <SettingsScaffold title="Log entry" detail>
      <StatusTag intent="ready" label="Allowed" />
      <Text variant="title">You allowed {site}</Text>
      <Text variant="footnote" tone="faint">
        Today at 09:18
      </Text>
      <SettingsGroup title="Details">
        <SettingsListPanel>
          <Fact label="Host" value={site} />
          <Fact label="Port" value={port(443).replace('Port ', '')} />
          <Fact label="Project" value={project} />
          <Fact label="Allowed by" value="You" />
          <Fact label="Valid" value="Always" />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
