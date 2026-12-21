import {
  codeReviewPassStatement,
  isBlocking,
  mayPass,
  type CodeReviewReceipt,
  type VerityClient,
} from '@verity/mobile';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useDeviceSignature } from '../../hooks/useDeviceSignature';
import { signWithThisDevice } from '../../lib/approvalDevices';
import { verdictLeading } from '../network/firewallLeading';
import { ApprovalCard, ApprovalNote, StatusTag, Text } from '../ui';

/**
 * A Server code review that waits for the person (docs/code-review-receipts.md): a
 * finding the agent declined and the reviewer upheld, or the round limit. Sending it
 * back needs no signature — it asks for more review; passing it is signed on this device.
 * A review that could not complete is offered for passing too: the agent runs it
 * again on its own, but one the Server cannot complete would hold the commit for good.
 */
export function CodeReviewDecisionCard({
  client,
  sessionId,
  projectId,
  review,
  onDecided,
}: {
  client: VerityClient;
  sessionId: string;
  projectId: string | undefined;
  review: CodeReviewReceipt | null;
  onDecided: (review: CodeReviewReceipt | null) => void;
}) {
  const waiting = mayPass(review) ? review : null;
  const signature = useDeviceSignature(waiting ? projectId : undefined);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  if (!waiting || projectId === undefined) return null;
  const disputed = waiting.state === 'disputed';
  const failed = waiting.state === 'failed';
  const declined = new Map(
    waiting.triage
      .filter((entry) => entry.verdict === 'declined')
      .map((entry) => [entry.findingId, entry.reason]),
  );
  const shown = (failed ? [] : waiting.findings)
    .filter((finding) => (disputed ? declined.has(finding.id) : true))
    .sort((a, b) => Number(isBlocking(b.severity)) - Number(isBlocking(a.severity)));
  const sendBack = async () => {
    setSending(true);
    setError(undefined);
    try {
      onDecided(await client.codeReviews.anotherRound(sessionId, waiting.id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not send the review back.');
    } finally {
      setSending(false);
    }
  };
  const pass = () =>
    signature.run(async () => {
      const approval = await signWithThisDevice(client, projectId, (context) =>
        codeReviewPassStatement(waiting, projectId, context),
      );
      onDecided(await client.codeReviews.pass(sessionId, waiting.id, approval));
    });
  // A browser holds no approval key; passing waits for the app on a device that has one.
  const browser = Platform.OS === 'web';
  const note = browser
    ? 'Passing is signed in the Verity app on your phone.'
    : (signature.error ?? signature.unavailable);
  const where = (finding: CodeReviewReceipt['findings'][number]) =>
    finding.file ? `${finding.file}${finding.line ? `:${String(finding.line)}` : ''}` : finding.id;
  return (
    <>
      <ApprovalCard
        key={waiting.id}
        // A failed review is usually run again by the agent: offered, not pinned.
        pinned={!failed}
        leading={verdictLeading('shield', 'requested')}
        title={
          disputed ? 'Review dispute' : failed ? 'Review could not run' : 'Review limit reached'
        }
        subtitle={`${waiting.branch} · ${waiting.headSha.slice(0, 7)} · round ${String(waiting.round)} of ${String(waiting.roundLimit)}`}
        alertLabel={
          disputed
            ? `The review of ${waiting.branch} needs your decision`
            : failed
              ? `The review of ${waiting.branch} could not run`
              : `The review of ${waiting.branch} reached its round limit`
        }
        actions={[
          // Running it again is the agent's own next step.
          ...(failed
            ? []
            : [
                {
                  label: disputed ? 'Fix it' : 'Allow one more round',
                  disabled: sending || signature.deciding,
                  loading: sending,
                  onPress: () => void sendBack(),
                },
              ]),
          {
            label: disputed
              ? 'Agent is right · Face ID'
              : failed
                ? 'Pass without review · Face ID'
                : 'Pass as is · Face ID',
            variant: 'primary',
            icon: 'check',
            disabled: browser || sending || signature.unavailable !== undefined,
            loading: signature.deciding,
            onPress: pass,
          },
        ]}
        footer={error || note ? <Text tone="attention">{error ?? note}</Text> : undefined}
      >
        {shown.map((finding) => (
          <View key={finding.id} style={styles.point}>
            <View style={styles.row}>
              <StatusTag
                intent={isBlocking(finding.severity) ? 'action' : 'optional'}
                label={finding.severity}
              />
              <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.flex}>
                {where(finding)}
              </Text>
            </View>
            <Text variant="bodySmall">{finding.text}</Text>
            {declined.get(finding.id) ? (
              <Text variant="bodySmall" tone="muted">
                Agent: {declined.get(finding.id)}
              </Text>
            ) : null}
          </View>
        ))}
        {failed && waiting.error ? (
          // Quoted, never vouched for: the error can echo text from the branch itself.
          <Text variant="bodySmall" tone="muted" numberOfLines={4}>
            Error, may quote the branch: “{waiting.error}”
          </Text>
        ) : null}
        <ApprovalNote>
          {disputed
            ? '“Agent is right” passes the review and is recorded with your name. “Fix it” sends the findings back to the agent.'
            : failed
              ? 'The agent can run the review again. Passing lets exactly this commit be pushed without a Server review and is recorded with your name; the Server did not scan it for secrets, so only the sandbox’s own scan and CI check it.'
              : 'Passing releases the branch with these points open and is recorded with your name. Another round sends them back to the agent.'}
        </ApprovalNote>
      </ApprovalCard>
      {signature.sheet}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  point: { gap: theme.spacing.xs, paddingBottom: theme.spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
}));
