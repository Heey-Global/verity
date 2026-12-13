import type { ReactNode } from 'react';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, HintBox, Row } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

/** What the Safe reports for the project, in the words the page shows. */
export type StopView =
  { kind: 'running' } | { kind: 'manual' } | { kind: 'canary' } | { kind: 'canary-shared' };

const stopHint: Record<Exclude<StopView['kind'], 'running'>, { title: string; message: string }> = {
  manual: {
    title: 'Secrets stopped',
    message:
      'Sam Weber stopped all secrets of this project today at 14:32. Agents get no secret until someone resumes them.',
  },
  canary: {
    title: 'Canary triggered',
    message:
      'Today at 14:32 an agent in Shop tried to use STRIPE_BACKUP_KEY. Nobody needs this secret, so the Safe stopped all secrets of this project.',
  },
  'canary-shared': {
    title: 'Canary triggered',
    message:
      'Today at 14:32 an agent in Website tried to use STRIPE_BACKUP_KEY, which Shop shares with it. The Safe stopped all secrets of Shop and Website.',
  },
};

/**
 * Project settings › Secrets as it is today (app/project/[id]/settings/secrets.tsx),
 * plus the stop notice at the top and the Emergency stop group at the end. Only
 * people with Manage see either; the Safe answers the stop status only to them.
 */
export function SecretsWithStop({
  stop,
  browser = false,
  deviceReady = true,
  sheet,
}: {
  stop: StopView;
  browser?: boolean;
  /** Whether this device approves secrets; resuming needs Face ID on one that does. */
  deviceReady?: boolean;
  sheet?: ReactNode;
}) {
  const stopped = stop.kind !== 'running';
  return (
    <SettingsScaffold
      title="Secrets"
      detail
      state={{ error: undefined, saving: false }}
      footer={<Button label="Add secret" icon="plus" onPress={ignore} fullWidth />}
    >
      {stop.kind === 'running' ? null : (
        <HintBox title={stopHint[stop.kind].title} message={stopHint[stop.kind].message}>
          {browser ? (
            <Button
              label="Resume in the Verity app"
              variant="secondary"
              size="small"
              disabled
              onPress={ignore}
            />
          ) : deviceReady ? (
            <Button label="Resume with Face ID" size="small" onPress={ignore} />
          ) : (
            <Button label="Set up this iPhone" variant="secondary" size="small" onPress={ignore} />
          )}
        </HintBox>
      )}
      <SettingsGroup
        title="Stored in Verity"
        description="Agents write the name. They never see the value."
      >
        <SettingsListPanel>
          <SettingsNavRow
            icon="key"
            title="STRIPE_SECRET_KEY"
            subtitle="Everyone who can work with code"
            onPress={ignore}
          />
          <SettingsNavRow
            icon="key"
            title="STRIPE_BACKUP_KEY"
            subtitle={
              stop.kind === 'canary' || stop.kind === 'canary-shared'
                ? 'Canary · triggered today at 14:32'
                : 'Canary · never used on purpose'
            }
            onPress={ignore}
          />
          <SettingsNavRow
            icon="key"
            title="MAILCHIMP_API_KEY"
            subtitle="Everyone in the project"
            onPress={ignore}
          />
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
      {stopped ? null : (
        <SettingsGroup
          title="Emergency stop"
          description="Blocks every secret of this project at once, for example when an agent behaves unexpectedly. Resuming needs Face ID on a device that approves secrets."
        >
          <Button label="Stop all secrets" variant="destructive" onPress={ignore} fullWidth />
        </SettingsGroup>
      )}
      {sheet}
    </SettingsScaffold>
  );
}
