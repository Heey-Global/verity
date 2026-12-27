import { projectTitle, type BackupStatus, type VerityClient } from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { Text } from '../../ui';
import { gitCheckText } from './diagnosticText';

type Attempt = NonNullable<Extract<BackupStatus, { available: true }>['attempt']>;

// Ordinals belong to the backup inventory, never to the user's project list.
// Resolve only UUIDs visible to this client and forget names when leaving the screen.
export function useBackupProjectNames(client: VerityClient, refs: string[]) {
  const [names, setNames] = useState<Map<string, string>>();
  const ids = refs.filter((ref) => !ref.startsWith('#')).join(',');
  useFocusEffect(
    useCallback(() => {
      if (!ids) return;
      let active = true;
      const requested = new Set(ids.split(','));
      void client.listProjects().then(
        (projects) => {
          if (active)
            setNames(
              new Map(
                projects.filter((p) => requested.has(p.id)).map((p) => [p.id, projectTitle(p)]),
              ),
            );
        },
        () => {
          if (active) setNames(undefined);
        },
      );
      return () => {
        active = false;
        setNames(undefined);
      };
    }, [client, ids]),
  );
  return (ref: string) => (ref.startsWith('#') ? ref : (names?.get(ref) ?? 'Project'));
}

export function GitChecks({
  attempt,
  projectName,
}: {
  attempt: Attempt;
  projectName: (ref: string) => string;
}) {
  const checks = attempt.gitChecks ?? [];
  return (
    <>
      {checks.map(({ projectRef, reason, outputTruncated }) => (
        <Text key={projectRef} variant="bodySmall">
          {projectName(projectRef)}
          {' · '}
          {gitCheckText(reason)}
          {outputTruncated ? ' · Output truncated' : ''}
        </Text>
      ))}
    </>
  );
}
