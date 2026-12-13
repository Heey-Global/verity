// Settings › Connectors › Managed AI accounts › Shared OpenCode: one OpenCode
// provider key the administrator shares with the members they choose, or with
// every member (ADR 0023 §3b). A member's own key takes precedence; the shared
// key never comes back to the app.
import { type SharedOpenCode, type VerityClient } from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';
import { SettingsMessage, SettingsScaffold } from '../../../../components/settings/SettingsChrome';
import {
  OpenCodeConnectionSection,
  OpenCodeModelChoice,
  OpenCodeModelList,
  OpenCodeModelsPending,
  OpenCodeSection,
  useModelChoice,
  type OpenCodeConnectionValues,
} from '../../../../components/settings/OpenCodeProviderSections';
import { Button, Group, Row, Sheet, Text, ToggleRow, useConfirm } from '../../../../components/ui';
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

const INTRO =
  "One provider key for the members you choose. Verity keeps each member's work apart and counts their tokens. A member's own key takes precedence.";

export function SharedOpenCodeView({ client }: { client: VerityClient }) {
  const [state, setState] = useState<SharedOpenCode | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<'members' | null>(null);
  const [values, setValues] = useState<OpenCodeConnectionValues>({
    label: '',
    baseUrl: '',
    apiKey: '',
  });
  // The fields start from the access once it loads, and again after a save.
  const [shownFor, setShownFor] = useState<string | null>(null);
  const [confirm, confirmSheet] = useConfirm();
  const api = client.providerAccounts;

  const refresh = useCallback(() => api.getSharedOpenCode().then(setState), [api]);
  const load = useCallback(() => {
    setError(undefined);
    refresh().catch((caught: unknown) =>
      setError(caught instanceof Error ? caught.message : 'Could not load the shared access'),
    );
  }, [refresh]);
  useFocusEffect(load);

  const access = state?.access ?? null;
  const accessKey = access === null ? null : `${access.id}:${access.baseUrl}:${access.label ?? ''}`;
  if (state !== null && accessKey !== shownFor) {
    setShownFor(accessKey);
    setValues({ label: access?.label ?? '', baseUrl: access?.baseUrl ?? '', apiKey: '' });
  }
  const [disabled, choose] = useModelChoice(
    access?.disabledModels ?? [],
    async (next) => {
      await api.setSharedOpenCodeModels(next);
      await refresh();
    },
    setError,
  );

  const run = (action: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(undefined);
    action()
      .then(load)
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : failure))
      .finally(() => setBusy(false));
  };

  const baseUrl = values.baseUrl.trim();
  const apiKey = values.apiKey.trim();
  const label = values.label.trim();
  // A new access needs a key, and so does a new address: the stored key only
  // ever goes to the host it was given for.
  const needsKey = access === null || origin(baseUrl) !== origin(access.baseUrl);
  const changed =
    access === null ||
    baseUrl !== access.baseUrl ||
    label !== (access.label ?? '') ||
    apiKey !== '';
  const ready = changed && baseUrl !== '' && (!needsKey || apiKey !== '');
  const save = () =>
    run(
      () =>
        api
          .saveSharedOpenCode({
            baseUrl,
            ...(apiKey === '' ? {} : { apiKey }),
            label: label === '' ? null : label,
          })
          .then(() => setValues((current) => ({ ...current, apiKey: '' }))),
      'Could not save the shared access',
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

  const people = state?.people ?? [];
  const granted = people.filter((person) => access?.grantees.includes(person.id));
  return (
    <SettingsScaffold
      title={TITLE}
      detail
      state={{ error, saving: busy }}
      onRetry={load}
      footer={
        state === null ? undefined : access === null ? (
          <Button label="Share" onPress={save} disabled={!ready} loading={busy} fullWidth />
        ) : (
          <Button label="Stop sharing" variant="destructive" onPress={remove} fullWidth />
        )
      }
    >
      {state === null ? null : (
        <OpenCodeConnectionSection
          intro={INTRO}
          values={values}
          onChange={setValues}
          keepsKey={!needsKey}
          action={
            access === null ? undefined : (
              <Button
                label="Check and save"
                variant="secondary"
                onPress={save}
                disabled={!ready || busy}
                fullWidth
              />
            )
          }
        />
      )}
      {state === null ? null : access === null ? (
        <OpenCodeModelsPending />
      ) : (
        <>
          {access.catalogModels === undefined ? (
            // An older server lists the models without a way to choose them.
            <OpenCodeModelList
              intro="Update the Verity server to choose which of these models members may use."
              models={access.models}
            />
          ) : (
            <OpenCodeModelChoice
              intro="Members see only the models you enable. Models the provider adds later are enabled automatically."
              catalog={access.catalogModels}
              disabled={disabled}
              onChange={choose}
            />
          )}
          <OpenCodeSection title="Who may use it">
            <Group>
              <ToggleRow
                title="All members"
                subtitle="Includes you and future members"
                value={access.allMembers}
                disabled={busy}
                onValueChange={(value) =>
                  run(
                    () => api.setSharedOpenCodeAllMembers(value),
                    'Could not change who may use it',
                  )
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
          </OpenCodeSection>
          <OpenCodeSection title="Usage">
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
          </OpenCodeSection>
        </>
      )}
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
