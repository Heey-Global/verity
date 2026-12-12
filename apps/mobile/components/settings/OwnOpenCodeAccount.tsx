// One of the person's own OpenCode providers, edited in place: its connection,
// checked with the provider before it is saved, and the models its sessions offer.
import type { ProviderConnection, VerityClient } from '@verity/mobile';
import { useState } from 'react';

import { Button } from '../ui';
import {
  OpenCodeConnectionSection,
  OpenCodeModelChoice,
  useModelChoice,
  type OpenCodeConnectionValues,
} from './OpenCodeProviderSections';

const valuesOf = (account: ProviderConnection): OpenCodeConnectionValues => ({
  label: account.label ?? '',
  baseUrl: account.baseUrl ?? '',
  apiKey: '',
});

export function OwnOpenCodeAccount({
  client,
  account,
  refresh,
  onError,
}: {
  client: VerityClient;
  account: ProviderConnection & { id: string };
  /** Reloads the accounts; resolves once the screen shows what the server holds. */
  refresh: () => Promise<void>;
  onError: (message: string | undefined) => void;
}) {
  const [values, setValues] = useState(() => valuesOf(account));
  const [saving, setSaving] = useState(false);
  const baseUrl = values.baseUrl.trim();
  const apiKey = values.apiKey.trim();
  const keepsAddress = baseUrl === account.baseUrl;
  const changed = values.label.trim() !== (account.label ?? '') || !keepsAddress || apiKey !== '';
  const ready = changed && baseUrl !== '' && (keepsAddress || apiKey !== '');
  const [disabled, choose] = useModelChoice(
    account.disabledModels ?? [],
    async (next) => {
      await client.providerAccounts.setOwnOpenCodeModels(account.id, next);
      await refresh();
    },
    onError,
  );

  const save = () => {
    if (!ready) return;
    setSaving(true);
    onError(undefined);
    client
      .setOpenCodeConnection({
        baseUrl,
        ...(apiKey === '' ? {} : { apiKey }),
        account: account.id,
        label: values.label.trim() || null,
      })
      .then(refresh)
      .then(() => setValues((current) => ({ ...current, apiKey: '' })))
      .catch((caught: unknown) =>
        onError(caught instanceof Error ? caught.message : 'Could not save the connection'),
      )
      .finally(() => setSaving(false));
  };

  return (
    <>
      <OpenCodeConnectionSection
        intro="Changes are checked with the provider before they are saved."
        values={values}
        onChange={setValues}
        keepsKey={keepsAddress}
        action={
          <Button
            label="Check and save"
            variant="secondary"
            onPress={save}
            disabled={!ready}
            loading={saving}
            fullWidth
          />
        }
      />
      <OpenCodeModelChoice
        intro="Choose which models your sessions offer. Models the provider adds later are enabled automatically."
        catalog={account.catalogModels ?? account.models}
        disabled={disabled}
        onChange={choose}
      />
    </>
  );
}
