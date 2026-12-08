import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, HintBox, Row, Sheet, Text, TextField } from '../../components/ui';

export const ignore = () => undefined;

export type Audience = 'everyone' | 'code' | 'me';

const audienceLabel: Record<Audience, string> = {
  everyone: 'Everyone in the project',
  code: 'Everyone who can work with code',
  me: 'Only you',
};

const ownSecrets: { name: string; audience: Audience }[] = [
  { name: 'STRIPE_SECRET_KEY', audience: 'code' },
  { name: 'MAILCHIMP_API_KEY', audience: 'everyone' },
  { name: 'NPM_TOKEN', audience: 'me' },
];

/**
 * Project settings › Connectors › Secrets: the secrets stored in Verity for
 * this project, the ones another project shares with it, and the existing
 * Doppler bindings as one row. Managers add and open secrets; members with
 * Code only read the list.
 */
export function ProjectSecrets({
  manage = true,
  empty = false,
  backup = true,
  sheet,
}: {
  manage?: boolean;
  empty?: boolean;
  backup?: boolean;
  sheet?: ReactNode;
}) {
  return (
    <SettingsScaffold
      title="Secrets"
      detail
      state={{ error: undefined, saving: false }}
      {...(manage
        ? { footer: <Button label="Add secret" icon="plus" onPress={ignore} fullWidth /> }
        : {})}
    >
      {backup ? null : (
        <HintBox
          title="No backup"
          message="If this server is lost, the secrets stored in Verity are lost with it."
        >
          <Button label="Set up backup" variant="secondary" size="small" onPress={ignore} />
        </HintBox>
      )}
      {empty ? (
        <SettingsGroup
          title="Stored in Verity"
          description="Keys and tokens your agents may use in this project. Agents write the name, for example API_KEY. They never see the value."
        >
          <SettingsListPanel>
            <Row title="No secrets yet" leading={{ icon: 'key' }} />
          </SettingsListPanel>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup
            title="Stored in Verity"
            description={
              manage
                ? 'Agents write the name. They never see the value.'
                : 'Agents write the name. They never see the value. Members who can manage the project add and change secrets.'
            }
          >
            <SettingsListPanel>
              {ownSecrets
                .filter((secret) => manage || secret.audience !== 'me')
                .map((secret) =>
                  manage ? (
                    <SettingsNavRow
                      key={secret.name}
                      icon="key"
                      title={secret.name}
                      subtitle={audienceLabel[secret.audience]}
                      onPress={ignore}
                    />
                  ) : (
                    <Row
                      key={secret.name}
                      leading={{ icon: 'key' }}
                      title={secret.name}
                      subtitle={audienceLabel[secret.audience]}
                    />
                  ),
                )}
            </SettingsListPanel>
          </SettingsGroup>
          <SettingsGroup title="From other projects">
            <SettingsListPanel>
              <Row
                leading={{ icon: 'key' }}
                title="APP_STORE_CONNECT_KEY"
                subtitle="From Website · Everyone who can work with code"
              />
            </SettingsListPanel>
          </SettingsGroup>
        </>
      )}
      <SettingsGroup title="Doppler">
        <SettingsListPanel>
          <SettingsNavRow
            icon="cloud"
            title="Doppler"
            subtitle="Projects and configs"
            status={{ intent: 'optional', label: 'shop/prd' }}
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      {sheet}
    </SettingsScaffold>
  );
}

/** Who may use a secret: a rule checked against each person's current rights. */
export function AudienceChoice({ selected }: { selected: Audience }) {
  return (
    <SettingsGroup
      title="Who can use it"
      description="Checked each time against the person's current rights, so people who join later are included."
    >
      <SettingsListPanel>
        <SettingsChoiceRow
          title="Everyone in the project"
          subtitle="Anyone who works with the agent here"
          selected={selected === 'everyone'}
          onPress={ignore}
        />
        <SettingsChoiceRow
          title="Everyone who can work with code"
          selected={selected === 'code'}
          onPress={ignore}
        />
        <SettingsChoiceRow
          title="Only you"
          subtitle="Only in your own turns"
          selected={selected === 'me'}
          onPress={ignore}
        />
      </SettingsListPanel>
    </SettingsGroup>
  );
}

/** The add sheet over the list. `keyChanged` blocks saving with the warning. */
export function AddSecret({ keyChanged = false }: { keyChanged?: boolean }) {
  return (
    <ProjectSecrets
      sheet={
        <Sheet
          visible
          title="Add secret"
          onClose={ignore}
          footer={<Button label="Save secret" fullWidth disabled={keyChanged} onPress={ignore} />}
        >
          <View style={styles.fields}>
            {keyChanged ? (
              <HintBox
                title="Saving is paused"
                message="This server's secret storage presents a different key than before. That happens after a reinstall without backup, or when someone tampers with the server. Ask the server's administrator before saving."
              />
            ) : null}
            <TextField label="Name" value="OPENAI_API_KEY" onChangeText={ignore} literal />
            <TextField
              label="Value"
              value="mockup-placeholder"
              onChangeText={ignore}
              secret
              literal
            />
            {keyChanged ? null : <AudienceChoice selected="code" />}
            <Text variant="footnote" tone="muted">
              This device encrypts the value for Verity's secret storage. Nobody can view it again
              after saving, not even you.
            </Text>
          </View>
        </Sheet>
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing.md },
}));
