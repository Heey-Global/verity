import type { AuditEvent, VerityClient } from '@verity/mobile';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

import { NetworkEventRow } from '../logs/NetworkEventRow';
import { Button, Text } from '../ui';
import { SettingsGroup, SettingsListPanel } from './SettingsChrome';

export function ProjectNetworkActivity({
  client,
  projectId,
  revision,
  canReadGlobalLogs,
}: {
  client: VerityClient;
  projectId: string;
  revision: number | undefined;
  canReadGlobalLogs: boolean;
}) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError(false);
    void client.projectNetworkActivity(projectId).then(
      (page) => {
        if (generation.current !== current) return;
        setEvents(page.events);
        setCursor(page.nextBefore);
        setLoading(false);
      },
      () => {
        if (generation.current !== current) return;
        setEvents([]);
        setCursor(null);
        setError(true);
        setLoading(false);
      },
    );
    return () => {
      generation.current++;
    };
  }, [client, projectId, revision, retry]);

  const older = async () => {
    if (!cursor || loading) return;
    const current = ++generation.current;
    setLoading(true);
    setError(false);
    try {
      const page = await client.projectNetworkActivity(projectId, cursor);
      if (generation.current !== current) return;
      setEvents((existing) => [...existing, ...page.events]);
      setCursor(page.nextBefore);
    } catch {
      if (generation.current === current) setError(true);
    } finally {
      if (generation.current === current) setLoading(false);
    }
  };

  return (
    <SettingsGroup title="Activity">
      {events.length ? (
        <SettingsListPanel>
          {(expanded ? events : events.slice(0, 3)).map((event) => (
            <NetworkEventRow key={event.eventId} event={event} />
          ))}
        </SettingsListPanel>
      ) : null}
      {!events.length && !error ? (
        <Text tone="muted">
          {loading ? 'Loading activity…' : 'No network activity recorded yet.'}
        </Text>
      ) : null}
      {error ? (
        <Button
          label="Could not load activity. Retry"
          variant="secondary"
          onPress={() => setRetry(retry + 1)}
        />
      ) : null}
      {canReadGlobalLogs ? (
        <Button
          label="Show all in Logs"
          variant="secondary"
          onPress={() =>
            router.push({
              pathname: '/settings/audit-logs',
              params: { category: 'network', projectId },
            })
          }
        />
      ) : null}
      {!canReadGlobalLogs && !expanded && (events.length > 3 || cursor !== null) ? (
        <Button
          label="Show all project activity"
          variant="secondary"
          onPress={() => setExpanded(true)}
        />
      ) : null}
      {expanded && cursor !== null ? (
        <Button
          label="Show older entries"
          variant="secondary"
          disabled={loading}
          onPress={() => void older()}
        />
      ) : null}
    </SettingsGroup>
  );
}
