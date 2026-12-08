// Destinations of a secret stored in Verity (docs/adr/0036-destination-bound-secret-placeholders.md):
// the HTTPS hosts it may reach. A shared secret's destinations are managed where it lives.
import {
  SECRET_DESTINATION_LIMIT,
  suggestDestinations,
  type SafeSecret,
  type VerityClient,
} from '@verity/mobile';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { safeSecretErrorMessage } from '../../lib/safeSecrets';
import { Button, HintBox, Row, Sheet, TextField } from '../ui';
import type { useConfirm } from '../ui';
import { SettingsGroup, SettingsListPanel, SettingsNavRow } from './SettingsChrome';

export function SecretDestinations({
  client,
  projectId,
  secret,
  managedIn,
  canManage,
  confirm,
  onChanged,
  onError,
}: {
  client: VerityClient;
  projectId: string;
  secret: SafeSecret;
  /** Set for a secret shared from another project, whose destinations are managed there. */
  managedIn?: string;
  /** Manage in this project; without it the destinations are only listed. */
  canManage: boolean;
  confirm: ReturnType<typeof useConfirm>[0];
  onChanged: (destinations: string[]) => void;
  onError: (message: string | undefined) => void;
}) {
  const [adding, setAdding] = useState(false);
  const destinations = secret.destinations ?? [];
  const editable = managedIn === undefined && canManage;

  const remove = (destination: string) =>
    confirm({
      title: `Remove ${destination}?`,
      message:
        destinations.length === 1
          ? `It is the last destination: every web request with ${secret.name} then names its host on the approval card again.`
          : `Web requests with ${secret.name} can no longer go to this host.`,
      confirmLabel: 'Remove',
      destructive: true,
      afterSheet: true,
      onConfirm: async () => {
        onError(undefined);
        try {
          onChanged(await client.safeSecrets.removeDestination(projectId, secret.id, destination));
        } catch (caught) {
          onError(safeSecretErrorMessage(caught, 'Could not remove the destination'));
          throw caught;
        }
      },
    });

  return (
    <>
      <SettingsGroup
        title="Destinations"
        description={
          managedIn === undefined
            ? 'Web requests with this secret can only go to these hosts.'
            : `Web requests with this secret can only go to these hosts. Managed in ${managedIn}.`
        }
      >
        <SettingsListPanel>
          {destinations.map((destination) => (
            <Row
              key={destination}
              leading={{ icon: 'globe' }}
              title={destination}
              {...(editable
                ? {
                    onPress: () => remove(destination),
                    accessibilityHint: 'Asks whether to remove this destination.',
                  }
                : {})}
            />
          ))}
          {editable && destinations.length < SECRET_DESTINATION_LIMIT ? (
            <SettingsNavRow icon="plus" title="Add destination" onPress={() => setAdding(true)} />
          ) : null}
          {!editable && destinations.length === 0 ? (
            <Row leading={{ icon: 'globe' }} title="No destinations yet" />
          ) : null}
        </SettingsListPanel>
      </SettingsGroup>
      {editable ? (
        <AddDestinationSheet
          client={client}
          projectId={projectId}
          secret={secret}
          visible={adding}
          onClose={() => setAdding(false)}
          onAdded={(next) => {
            setAdding(false);
            onChanged(next);
          }}
        />
      ) : null}
    </>
  );
}

function AddDestinationSheet({
  client,
  projectId,
  secret,
  visible,
  onClose,
  onAdded,
}: {
  client: VerityClient;
  projectId: string;
  secret: SafeSecret;
  visible: boolean;
  onClose: () => void;
  onAdded: (destinations: string[]) => void;
}) {
  const [host, setHost] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    if (!visible) return;
    setHost('');
    setError(undefined);
  }, [visible]);
  const suggestions = suggestDestinations(secret.name, secret.destinations ?? []);
  const provider = suggestions[0]?.provider;

  const add = async () => {
    setSaving(true);
    setError(undefined);
    try {
      onAdded(
        await client.safeSecrets.addDestination(projectId, secret.id, host.trim().toLowerCase()),
      );
    } catch (caught) {
      setError(safeSecretErrorMessage(caught, 'Could not add the destination'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      title="Add destination"
      onClose={onClose}
      footer={
        <Button
          label="Add destination"
          fullWidth
          loading={saving}
          disabled={saving || host.trim().length === 0}
          onPress={() => void add()}
        />
      }
    >
      <View style={styles.fields}>
        {error !== undefined ? <HintBox title="Not added" message={error} /> : null}
        <TextField
          label="Hostname"
          placeholder="api.example.com"
          value={host}
          onChangeText={setHost}
          literal
          maxLength={253}
        />
        {provider !== undefined ? (
          <SettingsGroup title={`Suggested for ${provider}`}>
            <SettingsListPanel>
              {suggestions.map((suggestion) => (
                <Row
                  key={suggestion.destination}
                  leading={{ icon: 'globe' }}
                  title={suggestion.destination}
                  {...(suggestion.detail === undefined ? {} : { subtitle: suggestion.detail })}
                  onPress={() => setHost(suggestion.destination)}
                />
              ))}
            </SettingsListPanel>
          </SettingsGroup>
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing.md },
}));
