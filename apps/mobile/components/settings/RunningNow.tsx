import type { UpdateFlow } from '@verity/mobile';

import { Row, StatusDot } from '../ui';
import { SettingsGroup, SettingsListPanel } from './SettingsChrome';

type Activity = NonNullable<UpdateFlow['activity']>[number];

function describe(entry: Activity): string {
  if (entry.kind === 'session') return 'Session · Agent working';
  if (entry.kind === 'preview') return 'Shared from this project';
  const previews = entry.previews ?? [];
  const preview =
    previews.length === 2
      ? 'Local and public preview'
      : previews[0] === 'local'
        ? 'Local preview'
        : previews[0] === 'public'
          ? 'Public preview'
          : undefined;
  return ['Dev server', preview].filter(Boolean).join(' · ');
}

/** What holds a sandbox update, by name, below the card that offers to go on. */
export function RunningNow({ activity }: { activity: readonly Activity[] }) {
  return (
    <SettingsGroup title="Running now">
      <SettingsListPanel>
        {activity.map((entry, index) => (
          <Row
            // Two sessions can share a name, so the position is part of the key.
            key={`${String(index)}-${entry.kind}-${entry.name}`}
            title={entry.name === 'another session' ? 'Another session' : entry.name}
            subtitle={describe(entry)}
            leading={{
              icon:
                entry.kind === 'session'
                  ? 'message-square'
                  : entry.kind === 'preview'
                    ? 'link'
                    : 'terminal',
            }}
            trailing={
              entry.kind === 'session' ? (
                <StatusDot intent="transient" label="Working" />
              ) : (
                <StatusDot intent="ready" label={entry.kind === 'preview' ? 'Shared' : 'Running'} />
              )
            }
          />
        ))}
      </SettingsListPanel>
    </SettingsGroup>
  );
}
