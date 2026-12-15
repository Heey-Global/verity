import { useCallback, useState } from 'react';
import type { VerityClient } from '@verity/mobile';

import { verdictLeading } from './network/firewallLeading';
import { ApprovalCard, ApprovalNote, Text } from './ui';
import { useScanResource } from '../lib/useScanResource';

/** Consent changes a standing project mandate, never just the current incident. */
export function QAApprovalCard({ client, sessionId }: { client: VerityClient; sessionId: string }) {
  const [saving, setSaving] = useState(false);
  const resource = useScanResource(
    useCallback(() => client.qaApprovals(sessionId), [client, sessionId]),
  );
  const proposal = resource.data?.proposals[0];
  if (!proposal) return null;
  const decide = async (allow: boolean) => {
    setSaving(true);
    try {
      await client.decideQAApproval(proposal.project_id, proposal.id, allow);
      resource.reload();
    } catch (error) {
      resource.setError(error instanceof Error ? error.message : 'Could not save your decision.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <ApprovalCard
      // A new proposal opens unfolded, never inheriting the last one's fold.
      key={proposal.id}
      pinned
      leading={verdictLeading('tool', 'requested')}
      title="Allow Verity to repair this project automatically?"
      subtitle={`QA found a failure in ${proposal.owner}/${proposal.repo} · ${proposal.resource}`}
      alertLabel="QA asks to repair this project automatically"
      actions={[
        { label: 'Keep monitoring', disabled: saving, onPress: () => void decide(false) },
        {
          label: 'Allow automatic repairs for this project',
          variant: 'primary',
          icon: 'check',
          disabled: saving,
          loading: saving,
          onPress: () => void decide(true),
        },
      ]}
      footer={resource.error ? <Text tone="attention">{resource.error}</Text> : undefined}
    >
      <ApprovalNote>
        This changes the project to Automatic repairs and also permits future repairs. Merge,
        release and deployment remain outside this permission.
      </ApprovalNote>
    </ApprovalCard>
  );
}
