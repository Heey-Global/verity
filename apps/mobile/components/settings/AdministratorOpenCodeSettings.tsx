import { type VerityClient } from '@verity/mobile';
import { useEffect, useRef, useState } from 'react';

import { OpenCodeModelChoice } from './OpenCodeProviderSections';
import { Text } from 'react-native';

import {
  SecretPasteField,
  SettingsField,
  SettingsGroup,
  SettingsPanel,
  SettingsSaveState,
  SettingsScaffold,
} from './SettingsChrome';
import { settingsStyles as styles } from './settingsStyles';
import {
  retryFailedVeritySettings,
  saveVeritySettings,
  useLoadVeritySettings,
  useVeritySettings,
  veritySettingsSnapshot,
} from '../../lib/settingsStore';
import { useSecretFields } from '../../lib/useSecretFields';
import { useSettingsFields } from '../../lib/useSettingsFields';

const TEXT_FIELDS = ['opencodeBaseUrl'] as const;
const SECRET_FIELDS = ['opencodeApiKey'] as const;

function modelIds(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(/[\n,]/u)
    .map((model) => model.trim())
    .filter((model, index, all) => model.length > 0 && all.indexOf(model) === index)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
}

export function AdministratorOpenCodeSettingsView({ client }: { client: VerityClient }) {
  const reload = useLoadVeritySettings(client);
  const { settings, secretStatus, error } = useVeritySettings();
  const text = useSettingsFields(client, TEXT_FIELDS);
  const secrets = useSecretFields(client, SECRET_FIELDS);
  const models = modelIds(settings?.opencodeModels);
  const [disabled, setDisabled] = useState(() => new Set<string>());
  const desiredDisabled = useRef(disabled);
  const pendingModelSaves = useRef(0);
  const writable = secretStatus === 'unlocked' || secretStatus === 'unmanaged';

  // The list opens once the saved choice is in place, so it opens in its order.
  const [synced, setSynced] = useState(false);
  const loaded = settings !== null && settings !== undefined;
  useEffect(() => {
    // Earlier queued responses must not undo choices still waiting to be saved.
    if (pendingModelSaves.current > 0) return;
    const next = new Set(modelIds(settings?.opencodeDisabledModels));
    desiredDisabled.current = next;
    setDisabled(next);
    if (loaded) setSynced(true);
  }, [settings?.opencodeDisabledModels, loaded]);

  const saveDisabled = (next: Set<string>) => {
    if (!writable) return;
    desiredDisabled.current = next;
    setDisabled(next);
    pendingModelSaves.current += 1;
    void saveVeritySettings(client, {
      opencodeDisabledModels: models.filter((model) => next.has(model)).join('\n'),
    }).then(() => {
      pendingModelSaves.current -= 1;
      if (pendingModelSaves.current > 0) return;
      // Failed writes remain retryable in the shared store; show only the last
      // confirmed selection once the queue settles instead of claiming it saved.
      const confirmed = new Set(
        modelIds(veritySettingsSnapshot().settings?.opencodeDisabledModels),
      );
      desiredDisabled.current = confirmed;
      setDisabled(confirmed);
    });
  };

  return (
    <SettingsScaffold
      title="OpenCode"
      detail
      onRetry={() => {
        const dirty = text.dirty || secrets.dirty;
        if (text.dirty) text.commit();
        if (secrets.dirty) secrets.commit();
        if (!dirty) {
          void retryFailedVeritySettings(client).then((retried) => {
            if (!retried) reload();
          });
        }
      }}
    >
      <SettingsGroup title="Connection" description="OpenAI-compatible API used by OpenCode.">
        <SettingsPanel>
          <SettingsField
            label="API base URL"
            value={text.values.opencodeBaseUrl}
            onChangeText={(value) => text.set('opencodeBaseUrl', value)}
            onBlur={text.commit}
            placeholder="https://api.example.com/v1"
            accessibilityLabel="OpenCode API base URL"
            keyboardType="url"
          />
          <SecretPasteField
            label="API key"
            placeholder="Paste the provider API key…"
            value={secrets.values.opencodeApiKey}
            onChangeText={(value) => secrets.set('opencodeApiKey', value)}
            configured={settings?.opencodeApiKeyConfigured ?? false}
            editable={writable}
            onBlur={secrets.commit}
            masked
          />
          {!writable ? (
            <Text style={styles.reproHint}>Unlock credentials to configure OpenCode.</Text>
          ) : null}
        </SettingsPanel>
      </SettingsGroup>

      {synced ? (
        <OpenCodeModelChoice
          intro="Choose which models sessions on the instance provider offer. Models the provider adds later are enabled automatically."
          catalog={models}
          disabled={disabled}
          onChange={saveDisabled}
          editable={writable}
          notice={writable ? undefined : 'Unlock credentials to change model availability.'}
        />
      ) : null}

      <SettingsSaveState dirty={text.dirty || secrets.dirty || error !== undefined} />
    </SettingsScaffold>
  );
}
