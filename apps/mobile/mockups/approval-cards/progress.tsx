import { ApprovalFlow, Text } from '../../components/ui';
import { DraftApprovalCard, Explanation, TabletSession, asked } from './parts';

const SUMMARY =
  'Fixed the backup snapshot path that reproduced the uncaught PostgreSQL 25P03, and verified that the export fails cleanly and a fresh checkout succeeds. All 38 focused tests, scoped lint, formatting and scoped type checking passed; the full server build exhausted its heap and still has to run on CI. The staging transaction that timed out at 22:31 remains unidentified: the server log shows the idle-in-transaction timeout, but not which request opened the transaction. Next step is to add the request id to the transaction log, deploy to staging and wait for the next occurrence. Until then the fix prevents the crash, so the server keeps running and the failed request is retried.';

/** `verity_publish_session_progress` with a long summary: the text scrolls inside the card. */
export default function ProgressMockup() {
  return (
    <TabletSession
      title="Fix PostgreSQL timeout crashing Verity Server"
      context="Verity"
      prompt="Finde heraus, warum der Server um 22:31 Uhr abgestürzt ist, und behebe es."
      reply="Scoped lint passed. The regression confirms that the backup snapshot can produce the same uncaught error on the original code."
      card={
        <DraftApprovalCard
          leading={asked('send')}
          title="Share this progress update with Verity?"
          subtitle="Marks the task as done"
          actions={[
            { label: 'Deny', icon: 'x' },
            { label: 'Share', variant: 'primary', icon: 'check' },
          ]}
        >
          <ApprovalFlow
            from={{
              icon: 'message-square',
              title: <Text variant="bodySmall">This session</Text>,
            }}
            to={{
              icon: 'users',
              title: <Text variant="bodySmall">Verity and linked sessions</Text>,
              detail: (
                <Text variant="footnote" tone="muted">
                  They read it as this session’s current state
                </Text>
              ),
            }}
          />
          <Text variant="bodySmall" selectable>
            {SUMMARY}
          </Text>
          <Explanation icon="check-circle">
            Marks the task as done. Verity reports the outcome to whoever asked for it.
          </Explanation>
        </DraftApprovalCard>
      }
    />
  );
}
