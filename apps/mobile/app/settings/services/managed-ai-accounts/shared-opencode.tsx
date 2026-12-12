// Settings › Connectors › Managed AI accounts › Shared OpenCode: one OpenCode
// provider key the administrator shares with the members they choose, or with
// every member (ADR 0023 §3b). A member's own key takes precedence; the shared
// key never comes back to the app.
import {
  accountDisplayName,
  modelDisplayName,
  type SharedOpenCode,
  type VerityClient,
} from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { AgentProviderIcon } from '../../../../components/AgentProviderIcon';
import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';
import { SettingsMessage, SettingsScaffold } from '../../../../components/settings/SettingsChrome';
import {
  Button,
  Card,
  Group,
  Row,
  SectionHeader,
  Sheet,
  Text,
  TextField,
  ToggleRow,
  useConfirm,
} from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { personName } from '../../../../lib/managedAccounts';

const TITLE = 'Shared OpenCode';

export default function SharedOpenCodeScreen() {
  return (
    <AdministratorOnly service={TITLE} screenTitle={TITLE}>
      <SharedOpenCodeContent />
    </AdministratorOnly>
  );
}

function SharedOpenCodeContent() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <SharedOpenCodeView client={client} />
  ) : (
    <SettingsMessage
      title="Not connected"
      subtitle="Connect to your Verity server first."
      screenTitle={TITLE}
    />
  );
}

/** Scheme, host and port of an address: where its key is sent. */
const origin = (url: string) =>
  /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/iu.exec(url)?.[0].toLowerCase() ?? url;

/** The provider address without its scheme, as a row's second line. */
const shortUrl = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '');

export function SharedOpenCodeView({ client }: { client: VerityClient }) {
  const { theme } = useUnistyles();
  const [state, setState] = useState<SharedOpenCode | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [sheet, setSheet] = useState<'models' | 'members' | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [label, setLabel] = useState('');
  const [confirm, confirmSheet] = useConfirm();
  const api = client.providerAccounts;

  const load = useCallback(() => {
    setError(undefined);
    api
      .getSharedOpenCode()
      .then(setState)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load the shared access'),
      );
  }, [api]);
  useFocusEffect(load);

  const run = (action: () => Promise<unknown>, failure: string, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    action()
      .then(() => {
        after?.();
        load();
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : failure))
      .finally(() => setBusy(false));
  };

  const access = state?.access ?? null;
  const edit = () => {
    setBaseUrl(access?.baseUrl ?? '');
    setLabel(access?.label ?? '');
    setApiKey('');
    setEditing(true);
  };
  const form = editing || (state !== null && access === null);
  // A new access needs a key, and so does a new address: the stored key only
  // ever goes to the host it was given for.
  const needsKey = access === null || origin(baseUrl.trim()) !== origin(access.baseUrl);
  const ready = baseUrl.trim() !== '' && (!needsKey || apiKey.trim() !== '');
  const save = () =>
    run(
      () =>
        api.saveSharedOpenCode({
          baseUrl: baseUrl.trim(),
          ...(apiKey.trim() === '' ? {} : { apiKey: apiKey.trim() }),
          label: label.trim() === '' ? null : label.trim(),
        }),
      'Could not save the shared access',
      () => setEditing(false),
    );
  const remove = () =>
    confirm({
      title: 'Stop sharing OpenCode?',
      message:
        'Members without their own OpenCode provider can no longer use OpenCode. Their recorded token usage is removed too.',
      confirmLabel: 'Stop sharing',
      destructive: true,
      onConfirm: async () => {
        setBusy(true);
        try {
          await api.removeSharedOpenCode();
          router.back();
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : 'Could not remove the access');
        } finally {
          setBusy(false);
        }
      },
    });

  if (form)
    return (
      <SettingsScaffold
        title={TITLE}
        detail
        state={{ error, saving: busy }}
        footer={
          <Button
            label={access === null ? 'Share' : 'Save'}
            onPress={save}
            disabled={!ready}
            loading={busy}
            fullWidth
          />
        }
      >
        <Text variant="bodySmall" tone="muted">
          One provider key for the members you choose. Verity keeps each member's OpenCode work
          apart and counts their tokens. A member's own key takes precedence.
        </Text>
        <Card stacked>
          <TextField
            label="Provider address"
            value={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="https://openrouter.ai/api/v1"
            keyboardType="url"
            literal
          />
          <TextField
            label={needsKey ? 'API key' : 'New API key (optional)'}
            value={apiKey}
            onChangeText={setApiKey}
            secret
            literal
          />
          <TextField label="Name (optional)" value={label} onChangeText={setLabel} />
        </Card>
      </SettingsScaffold>
    );

  const people = state?.people ?? [];
  const granted = people.filter((person) => access?.grantees.includes(person.id));
  const models = access?.models ?? [];
  return (
    <SettingsScaffold
      title={TITLE}
      detail
      state={{ error, saving: busy }}
      onRetry={load}
      footer={
        access === null ? undefined : (
          <Button label="Stop sharing" variant="destructive" onPress={remove} fullWidth />
        )
      }
    >
      {access === null ? null : (
        <>
          <SectionHeader title="Provider" />
          <Group>
            <Row
              leading={{
                element: (
                  <AgentProviderIcon provider="opencode" color={theme.colors.action} size={18} />
                ),
              }}
              title={accountDisplayName(access, 'OpenCode', false)}
              subtitle={shortUrl(access.baseUrl)}
              navigates
              onPress={edit}
            />
          </Group>
          <SectionHeader title="Models" />
          <Group>
            <Row
              title="Available models"
              subtitle={
                models.length === 0
                  ? 'The provider listed none'
                  : models.map((model) => modelDisplayName(model)).join(', ')
              }
              navigates
              onPress={() => setSheet('models')}
            />
          </Group>
          <SectionHeader title="Who may use it" />
          <Group>
            <ToggleRow
              title="All members"
              subtitle="Includes future members"
              value={access.allMembers}
              disabled={busy}
              onValueChange={(value) =>
                run(() => api.setSharedOpenCodeAllMembers(value), 'Could not change who may use it')
              }
            />
            {access.allMembers ? null : (
              <Row
                title="Selected members"
                subtitle={
                  granted.length === 0
                    ? 'Nobody yet'
                    : granted.map((person) => personName(person.name)).join(', ')
                }
                navigates
                onPress={() => setSheet('members')}
              />
            )}
          </Group>
          <SectionHeader title="Usage" />
          <Group>
            <Row
              leading={{ icon: 'bar-chart-2' }}
              title="Token usage"
              subtitle="By person and model"
              navigates
              onPress={() =>
                router.push('/settings/services/managed-ai-accounts/shared-opencode-usage')
              }
            />
          </Group>
        </>
      )}
      <Sheet visible={sheet === 'models'} title="Available models" onClose={() => setSheet(null)}>
        <Group>
          {models.map((model) => (
            <Row key={model} title={modelDisplayName(model)} subtitle={model} />
          ))}
        </Group>
      </Sheet>
      <Sheet visible={sheet === 'members'} title="Selected members" onClose={() => setSheet(null)}>
        {people.length === 0 ? (
          <Text variant="bodySmall" tone="muted">
            Nobody else has joined yet. Invite people to a project first.
          </Text>
        ) : (
          <Group>
            {people.map((person) => (
              <ToggleRow
                key={person.id}
                title={
                  person.isViewer ? `${personName(person.name)} (you)` : personName(person.name)
                }
                subtitle={person.instanceOwner ? 'Instance owner' : undefined}
                value={access?.grantees.includes(person.id) === true}
                disabled={busy}
                onValueChange={(value) =>
                  run(
                    () => api.setSharedOpenCodeGrant(person.id, value),
                    'Could not change who may use it',
                  )
                }
              />
            ))}
          </Group>
        )}
      </Sheet>
      {confirmSheet}
    </SettingsScaffold>
  );
}
