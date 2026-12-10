import { useCallback, useEffect, useState } from 'react';
import type { ReplacedRepository, VerityClient } from '@verity/mobile';

import { Button, Card, Group, Text } from '../ui';

/**
 * Whether the project's GitHub repository was recreated empty and waits for a
 * decision. Read when the page opens and whenever it reloads, not on a timer:
 * the state only arises when Verity follows a recreated repository.
 */
export function useReplacedRepository(
  client: VerityClient,
  projectId: string,
  enabled: boolean,
  revision: unknown,
) {
  // Keyed by project: a page that moves to another project never shows (or
  // answers) the previous project's question.
  const [data, setData] = useState<{ projectId: string; value: ReplacedRepository }>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    // Inside the chain, so a client without the call fails into the catch below.
    Promise.resolve()
      .then(() => client.replacedRepository.get(projectId))
      .then((value) => {
        if (active) setData({ projectId, value });
      })
      // An older server without the route, or a person without access: no card.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, projectId, enabled, revision, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const current = data?.projectId === projectId ? data.value : undefined;
  return { pending: enabled && current?.awaitingDecision === true ? current : undefined, reload };
}

/** Upload the previous history into the recreated repository, or start it empty. */
export function ReplacedRepositoryCard({
  client,
  projectId,
  repository,
  onDecided,
}: {
  client: VerityClient;
  projectId: string;
  repository: string;
  onDecided: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const decide = async (action: 'push' | 'start-empty') => {
    setSaving(true);
    setError(undefined);
    try {
      await client.replacedRepository.decide(projectId, action);
      onDecided();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save your decision.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card stacked attention>
      <Text>{repository} was recreated on GitHub</Text>
      <Text variant="footnote">
        The new repository is empty. This server still has the project&apos;s previous history.
        Upload it to the new repository, or start empty and keep the previous history only on this
        server.
      </Text>
      {error ? <Text variant="footnote">{error}</Text> : null}
      <Group>
        <Button
          label="Upload previous history"
          disabled={saving}
          onPress={() => void decide('push')}
        />
        <Button
          label="Start empty"
          variant="secondary"
          disabled={saving}
          onPress={() => void decide('start-empty')}
        />
      </Group>
    </Card>
  );
}
