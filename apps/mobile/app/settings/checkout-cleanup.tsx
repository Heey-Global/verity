import type { CheckoutCleanup, CheckoutCleanupMode, CheckoutKeepReason } from '@verity/events';
import type { VerityClient } from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { ConfirmSheet, Text } from '../../components/ui';
import { formatBytes } from '../../lib/auditLabels';
import { createVerityClient } from '../../lib/client';

const MODES: { mode: CheckoutCleanupMode; title: string; subtitle: string }[] = [
  {
    mode: 'remove',
    title: 'Remove automatically',
    subtitle: 'Only files that are saved elsewhere.',
  },
  { mode: 'report', title: 'Report only', subtitle: 'Checks the files, but removes nothing.' },
  { mode: 'off', title: 'Off', subtitle: 'No checks and no removal.' },
];

const REASONS: Record<CheckoutKeepReason, string> = {
  recent: 'Changed recently',
  in_use: 'Packages used by another folder',
  changes: 'Unsaved changes',
  not_published: 'Commits not on the code host',
  stash: 'Stashed changes',
  ignored_files: 'Files Git ignores, such as .env',
  nested_repository: 'Another repository inside',
  git_operation: 'Unfinished Git operation',
  not_regenerable: 'Other files without Git',
  ownership_incomplete: 'Owner unclear',
  not_checkable: 'Could not be checked',
  backup_running: 'Waiting for a backup',
};

const folders = (count: number) => (count === 1 ? '1 folder' : `${String(count)} folders`);

/** Sizes are a lower bound whenever a folder could not be measured. */
function amount(sum: { count: number; bytes: number; unmeasured: number }): string {
  if (sum.count === 0 || sum.unmeasured === sum.count) return folders(sum.count);
  return `${folders(sum.count)}, ${sum.unmeasured > 0 ? 'at least ' : ''}${formatBytes(sum.bytes)}`;
}

export default function CheckoutCleanupScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client)
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Connect to your Verity server to manage leftover files."
        screenTitle="Leftover session files"
      />
    );
  return <CheckoutCleanupView client={client} />;
}

function CheckoutCleanupView({ client }: { client: VerityClient }) {
  const [status, setStatus] = useState<CheckoutCleanup>();
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const load = useCallback(() => {
    let active = true;
    client.getCheckoutCleanup().then(
      (value) => {
        if (!active) return;
        setStatus(value);
        setProblem(undefined);
      },
      () => {
        if (active) setProblem('Could not load this from the server. Update it if it is older.');
      },
    );
    return () => {
      active = false;
    };
  }, [client]);
  useFocusEffect(load);

  const save = (mode: CheckoutCleanupMode) => {
    setSaving(true);
    client
      .setCheckoutCleanup(mode)
      .then(
        (value) => {
          setStatus(value);
          setProblem(undefined);
        },
        async () => {
          // The answer can be lost after the change was stored: show what counts.
          const current = await client.getCheckoutCleanup().catch(() => undefined);
          if (current) setStatus(current);
          setProblem(
            current?.mode === mode
              ? undefined
              : current
                ? 'The setting was not changed. Try again.'
                : 'The change could not be confirmed. Check your connection.',
          );
        },
      )
      .finally(() => setSaving(false));
  };

  return (
    <SettingsScaffold
      title="Leftover session files"
      detail
      state={{ error: problem, saving }}
      onRetry={load}
    >
      {status ? (
        <>
          <SettingsGroup
            title="Clean up"
            description="Folders in your projects that no longer belong to a session."
          >
            <SettingsListPanel>
              {MODES.map(({ mode, title, subtitle }) => (
                <SettingsChoiceRow
                  key={mode}
                  title={title}
                  subtitle={subtitle}
                  selected={status.mode === mode}
                  disabled={saving}
                  onPress={() => {
                    if (mode === status.mode) return;
                    if (mode === 'remove') setConfirming(true);
                    else save(mode);
                  }}
                />
              ))}
            </SettingsListPanel>
          </SettingsGroup>
          <Results status={status} />
          <ConfirmSheet
            visible={confirming}
            title="Remove automatically?"
            message={`Verity removes folders unchanged for ${String(status.unchangedDays)} days whose commits are on the code host. It keeps a copy without build files for ${String(status.copyDays)} days, then deletes it. Folders with unsaved work stay.`}
            confirmLabel="Remove automatically"
            onConfirm={() => {
              setConfirming(false);
              save('remove');
            }}
            onCancel={() => setConfirming(false)}
          />
        </>
      ) : null}
    </SettingsScaffold>
  );
}

function Results({ status }: { status: CheckoutCleanup }) {
  if (status.observedAt === null)
    return (
      <SettingsGroup title="Results">
        <Text tone="muted">
          {status.mode === 'off' ? 'Nothing checked yet.' : 'The first check has not finished yet.'}
        </Text>
      </SettingsGroup>
    );
  return (
    <SettingsGroup title="Results">
      <Text>Can be removed: {amount(status.eligible)}</Text>
      <Text>Removed so far: {amount(status.removed)}</Text>
      {status.copies.count > 0 ? <Text>Copies kept: {folders(status.copies.count)}</Text> : null}
      {status.kept.map((kept) => (
        <Text key={kept.reason} tone="muted">
          Kept, {REASONS[kept.reason]}: {amount(kept)}
        </Text>
      ))}
      <Text tone="muted">
        Last check {new Date(status.observedAt).toLocaleString()}
        {status.complete ? '' : '. Some folders have not been checked yet.'}
      </Text>
    </SettingsGroup>
  );
}
