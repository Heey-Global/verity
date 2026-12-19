import {
  VerityApiError,
  type IntegrationAccount,
  type IntegrationSource,
  type VerityClient,
} from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import {
  SecretPasteField,
  SettingsField,
  SettingsGroup,
  SettingsMessage,
  SettingsPanel,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { settingsStyles as styles } from '../../../../components/settings/settingsStyles';
import { StatusPill } from '../../../../components/StatusPill';
import { createVerityClient } from '../../../../lib/client';
import { Button } from '../../../../components/ui';
import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';
import { MatrixImportErrors } from '../../../../components/settings/MatrixImportErrors';

function MatrixScreenContent() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client) {
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Connect to your Verity server to configure Matrix."
        screenTitle="Matrix"
      />
    );
  }
  return <MatrixView client={client} />;
}

type SavedAccount = { endpoint: string; username: string; passwordConfigured: boolean };

/**
 * The Matrix account form has two shapes, because the server has two rules.
 *
 * Before the first save every field is required. After it, the homeserver and
 * account ID are fixed — the server refuses to change them because the worker's
 * device store and room bindings belong to that identity — and only the password
 * may be replaced. Showing the fixed values as editable inputs invited edits the
 * server would reject, so the configured shape shows them as plain text and
 * offers nothing but a password box.
 */
function MatrixView({ client }: { client: VerityClient }) {
  const [connection, setConnection] = useState<IntegrationAccount | null>(null);
  const [importProblems, setImportProblems] = useState<IntegrationSource[]>([]);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedAccount | null>(null);
  const [endpoint, setEndpoint] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [savedAt, setSavedAt] = useState<number | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const integrations = await client.listIntegrations();
      const matrix = integrations.accounts.find((account) => account.provider === 'matrix') ?? null;
      setConnection(matrix);
      // Import errors belong to the room they happened in, so they are shown with
      // the Matrix connection rather than in Diagnostics.
      setImportProblems(
        matrix === null
          ? []
          : integrations.sources.filter(
              (source) =>
                source.accountId === matrix.id &&
                (source.importDiagnostics.length > 0 || source.importDiagnosticsTruncated),
            ),
      );
      setStatusError(null);
    } catch {
      // Old problems next to a failed load would read as current.
      setImportProblems([]);
      setStatusError('Could not load the Matrix connection status. Retry to refresh it.');
    }
  }, [client]);

  const reload = useCallback(async () => {
    void loadStatus();
    try {
      const config = await client.getMatrixConfig();
      setSaved(
        config
          ? {
              endpoint: config.endpoint,
              username: config.username,
              passwordConfigured: config.passwordConfigured,
            }
          : null,
      );
      setLoadError(null);
    } catch (cause) {
      setLoadError(
        cause instanceof VerityApiError && cause.status === 404
          ? 'Matrix settings are unavailable on this Verity server. Update the server and retry.'
          : 'Could not load Matrix settings. Check the server connection and retry.',
      );
    } finally {
      setLoading(false);
    }
  }, [client, loadStatus]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  const configured = saved !== null;
  // What a save would send: the fixed identity once configured, the typed one before.
  const account = saved
    ? { endpoint: saved.endpoint, username: saved.username }
    : { endpoint: endpoint.trim(), username: username.trim() };
  const passwordConfigured = saved?.passwordConfigured ?? false;
  const dirty = configured
    ? password !== ''
    : endpoint.trim() !== '' || username.trim() !== '' || password !== '';
  const complete = account.endpoint !== '' && account.username !== '' && password !== '';
  const canSave = complete && !busy;

  const save = async () => {
    setBusy(true);
    try {
      await client.saveMatrixConfig({ ...account, password });
      setPassword('');
      setSaveError(null);
      setSavedAt(Date.now());
      await reload();
    } catch (cause) {
      setSaveError(
        cause instanceof VerityApiError
          ? cause.status === 404
            ? 'Matrix settings are unavailable on this Verity server. Update the server and retry.'
            : cause.status === 409
              ? cause.message
              : cause.status === 400
                ? 'Check the Matrix URL and account ID.'
                : `Could not save the Matrix account (server error ${cause.status}).`
          : 'Could not reach the Verity server to save the Matrix account.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScaffold title="Matrix" detail onRetry={() => void reload()}>
      {connection ? (
        <SettingsGroup title="Connection">
          <SettingsPanel>
            <StatusPill
              intent={
                connection.status === 'online'
                  ? 'ready'
                  : connection.status === 'error'
                    ? 'needsSetup'
                    : 'transient'
              }
              label={connection.status}
            />
            {connection.lastError ? (
              <Text style={styles.fieldError} selectable>
                {connection.lastError}
              </Text>
            ) : null}
          </SettingsPanel>
        </SettingsGroup>
      ) : null}
      {importProblems.length > 0 ? (
        <SettingsGroup
          title="Import problems"
          description="Messages from these rooms could not be imported yet. Verity keeps retrying."
        >
          {importProblems.map((source) => (
            <SettingsPanel key={`${source.accountId}:${source.sourceId}`}>
              <Text style={styles.pathLabel}>{source.displayName}</Text>
              <MatrixImportErrors source={source} />
            </SettingsPanel>
          ))}
        </SettingsGroup>
      ) : null}
      {statusError ? (
        <SettingsPanel>
          <Text style={styles.reproHint}>{statusError}</Text>
        </SettingsPanel>
      ) : null}
      <SettingsGroup
        title="Account"
        description={
          configured
            ? 'The homeserver and account ID are fixed once saved. Only the password can be replaced.'
            : 'One Matrix account serves all projects.'
        }
      >
        {loading ? (
          <ActivityIndicator />
        ) : loadError ? null : (
          <SettingsPanel>
            {saved ? (
              <>
                <View style={styles.pathContent}>
                  <Text style={styles.pathLabel}>Homeserver URL</Text>
                  <Text style={styles.reproSubtitle} selectable>
                    {saved.endpoint}
                  </Text>
                </View>
                <View style={styles.pathContent}>
                  <Text style={styles.pathLabel}>Account ID</Text>
                  <Text style={styles.reproSubtitle} selectable>
                    {saved.username}
                  </Text>
                </View>
              </>
            ) : (
              <>
                <SettingsField
                  label="Homeserver URL"
                  value={endpoint}
                  onChangeText={setEndpoint}
                  onBlur={() => {}}
                  placeholder="https://matrix.example.com"
                  accessibilityLabel="Matrix homeserver URL"
                  keyboardType="url"
                />
                <SettingsField
                  label="Account ID"
                  value={username}
                  onChangeText={setUsername}
                  onBlur={() => {}}
                  placeholder="@verity:example.com"
                  accessibilityLabel="Matrix account ID"
                />
              </>
            )}
            <SecretPasteField
              label="Password"
              placeholder={passwordConfigured ? 'Enter a new password to replace it' : 'Password'}
              value={password}
              onChangeText={setPassword}
              configured={passwordConfigured}
              editable={!busy}
              onBlur={() => {}}
              accessibilityLabel="Matrix password"
              masked
            />
            <Button
              label={configured ? 'Update password' : 'Save Matrix account'}
              loading={busy}
              disabled={!canSave && !busy}
              onPress={() => void save()}
              fullWidth
            />
            {saveError ? <Text style={styles.fieldError}>{saveError}</Text> : null}
            <Text style={styles.settingsSaveState} accessibilityLiveRegion="polite">
              {busy
                ? 'Saving changes…'
                : dirty
                  ? 'Unsaved changes'
                  : savedAt !== undefined
                    ? `Saved at ${new Date(savedAt).toLocaleTimeString()}.`
                    : ''}
            </Text>
            <Text style={styles.reproHint}>
              {configured
                ? "The password is stored encrypted on the server. To use a different homeserver or account, reset the connector's device store and room bindings first."
                : "The password is stored encrypted on the server. Assign invited rooms in each project's settings."}
            </Text>
          </SettingsPanel>
        )}
      </SettingsGroup>
      {loadError ? (
        <SettingsPanel>
          <Text style={styles.reproHint}>{loadError}</Text>
        </SettingsPanel>
      ) : null}
    </SettingsScaffold>
  );
}

export default function MatrixScreen() {
  return (
    <AdministratorOnly service="Matrix" screenTitle="Matrix">
      <MatrixScreenContent />
    </AdministratorOnly>
  );
}
