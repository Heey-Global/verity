import type { qaAssignmentView } from '@verity/mobile';
import { router } from 'expo-router';

import { Button, Card, CardHead, StatusTag } from './ui';

/** A QA assignment an agent started from chat, with its confirmed state. */
export function QAAssignmentToolCard({
  assignment,
}: {
  assignment: NonNullable<ReturnType<typeof qaAssignmentView>>;
}) {
  return (
    <Card stacked attention={assignment.status === 'blocked' || assignment.status === 'waiting'}>
      <CardHead
        title={assignment.title}
        subtitle={assignment.reason}
        trailing={
          <StatusTag
            intent={
              assignment.status === 'completed'
                ? 'ready'
                : assignment.status === 'blocked' || assignment.status === 'waiting'
                  ? 'needsSetup'
                  : 'unknown'
            }
            label={assignment.label}
          />
        }
      />
      {assignment.sessionId ? (
        <Button
          label="Open project session"
          onPress={() =>
            router.push({ pathname: '/session/[id]', params: { id: assignment.sessionId! } })
          }
        />
      ) : null}
    </Card>
  );
}
