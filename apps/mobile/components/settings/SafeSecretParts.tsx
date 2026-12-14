// Shared parts of Project settings › Secrets (docs/adr/0035-built-in-safe-storage.md):
// loading the list, the usage rule and the sheet that takes a value. Values are
// encrypted on this device and never shown again.
import {
  projectTitle,
  type ProjectRecord,
  type SafeSecret,
  type SafeSecretList,
  type SafeSecretUsage,
  type VerityClient,
} from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '../Icon';
import { Button, HintBox, Sheet, Text, TextField } from '../ui';
import { SettingsChoiceRow, SettingsGroup, SettingsListPanel } from './SettingsChrome';
import {
  createSafeSecret,
  SafeKeyChangedError,
  replaceSafeSecretValue,
  safeKeyChanged,
  safeSecretErrorMessage,
} from '../../lib/safeSecrets';

const NAME = /^[A-Z][A-Z0-9_]*$/u;

/** The project's secrets and the names of the other projects they relate to. */
export function useSafeSecretList(client: VerityClient, projectId: string) {
  const [list, setList] = useState<SafeSecretList | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [error, setError] = useState<string | undefined>();
  const load = useCallback(() => {
    setError(undefined);
    client.safeSecrets
      .list(projectId)
      .then(setList)
      .catch((caught: unknown) =>
        setError(safeSecretErrorMessage(caught, 'Could not load secrets')),
      );
    client
      .listProjects()
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [client, projectId]);
  useFocusEffect(load);
  const projectName = (id: string) => {
    const project = projects.find((candidate) => candidate.id === id);
    return project === undefined ? 'another project' : projectTitle(project);
  };
  return { list, setList, projects, projectName, error, setError, load };
}

/** Who may use a secret: a rule checked each time against the person's current rights. */
export function UsageChoice({
  selected,
  onSelect,
  disabled = false,
}: {
  selected: SafeSecretUsage;
  onSelect: (usage: SafeSecretUsage) => void;
  disabled?: boolean;
}) {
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
          disabled={disabled}
          onPress={() => onSelect('everyone')}
        />
        <SettingsChoiceRow
          title="Everyone who can work with code"
          selected={selected === 'code'}
          disabled={disabled}
          onPress={() => onSelect('code')}
        />
        <SettingsChoiceRow
          title="Only you"
          subtitle="Only in your own turns"
          selected={selected === 'owner'}
          disabled={disabled}
          onPress={() => onSelect('owner')}
        />
      </SettingsListPanel>
    </SettingsGroup>
  );
}

/**
 * Adds a secret, or replaces the value of `replacing`. Saving pauses with a warning when
 * the Safe presents another key than this device pinned for the server.
 */
export function SecretValueSheet({
  client,
  projectId,
  viewerId,
  replacing,
  offerUsage,
  visible,
  onClose,
  onSaved,
  signValue,
  valueProtected = false,
  initialName = '',
  initialValue = '',
  checkKey = safeKeyChanged,
}: {
  /**
   * Prefills a new secret, as when a value pasted into a chat is stored instead.
   * These and `checkKey` reset the form when they change: pass stable values.
   */
  initialName?: string;
  initialValue?: string;
  /** Whether the Safe's key changed; mockups, which have no device key store, answer themselves. */
  checkKey?: typeof safeKeyChanged;
  /** A protected secret's new value is signed on this device (ADR 0038). */
  signValue?: Parameters<typeof replaceSafeSecretValue>[1]['sign'];
  /** The secret is known to be protected: sign before sending. */
  valueProtected?: boolean;
  client: VerityClient;
  projectId: string;
  viewerId: string;
  replacing?: SafeSecret;
  /** ADR 0035: the rule is offered when adding only if the project has other members. */
  offerUsage: boolean;
  visible: boolean;
  onClose: () => void;
  onSaved: (secret: SafeSecret) => void;
}) {
  const { theme } = useUnistyles();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [usage, setUsage] = useState<SafeSecretUsage>('code');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [keyChanged, setKeyChanged] = useState(false);

  // Checked when the sheet opens, so nobody types a value that cannot be saved.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setName(initialName);
    setValue(initialValue);
    setUsage('code');
    setError(undefined);
    setKeyChanged(false);
    checkKey(client, projectId)
      .then((changed) => {
        if (active) setKeyChanged(changed);
      })
      .catch((caught: unknown) => {
        if (active) setError(safeSecretErrorMessage(caught, 'Could not save'));
      });
    return () => {
      active = false;
    };
  }, [client, projectId, visible, initialName, initialValue, checkKey]);

  const nameInvalid = replacing === undefined && name.length > 0 && !NAME.test(name);
  const ready =
    !keyChanged &&
    !saving &&
    value.length > 0 &&
    (replacing !== undefined || (NAME.test(name) && name.length <= 128));

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const saved =
        replacing === undefined
          ? await createSafeSecret(client, { projectId, viewerId, name, value, usage })
          : await replaceSafeSecretValue(client, {
              projectId,
              viewerId,
              secret: replacing,
              value,
              ...(signValue === undefined ? {} : { sign: signValue, protected: valueProtected }),
            });
      setValue('');
      onSaved(saved);
    } catch (caught) {
      setError(safeSecretErrorMessage(caught, 'Could not save the secret'));
      if (caught instanceof SafeKeyChangedError) setKeyChanged(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      title={replacing === undefined ? 'Add secret' : `Replace ${replacing.name}`}
      titleLeading={<Icon name="key" size={22} color={theme.colors.textMuted} />}
      onClose={() => {
        setValue('');
        onClose();
      }}
      footer={
        <Button
          label={replacing === undefined ? 'Save secret' : 'Save new value'}
          fullWidth
          loading={saving}
          disabled={!ready}
          onPress={() => void save()}
        />
      }
    >
      <View style={styles.fields}>
        {keyChanged ? (
          <HintBox
            title="Saving is paused"
            message="This server's secret storage presents a different key than before. That happens after a reinstall without backup, or when someone tampers with the server. Ask the server's administrator before saving."
          />
        ) : null}
        {error !== undefined && !keyChanged ? <HintBox title="Not saved" message={error} /> : null}
        {replacing === undefined ? (
          <TextField
            label="Name"
            value={name}
            onChangeText={(text) => setName(text.toUpperCase())}
            placeholder="API_KEY"
            literal
            maxLength={128}
            error={
              nameInvalid
                ? {
                    title: 'Not a valid name',
                    message: 'Use capital letters, digits and _, starting with a letter.',
                  }
                : undefined
            }
          />
        ) : null}
        <TextField label="Value" value={value} onChangeText={setValue} secret literal />
        {replacing === undefined && offerUsage && !keyChanged ? (
          <UsageChoice selected={usage} onSelect={setUsage} />
        ) : null}
        <Text variant="footnote" tone="muted">
          This device encrypts the value for Verity's secret storage. Nobody can view it again after
          saving, not even you.
        </Text>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing.md },
}));
