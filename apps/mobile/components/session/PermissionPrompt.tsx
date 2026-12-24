import { beginSessionSwitch, markSessionSwitch } from '@verity/mobile';
import type { ComponentProps } from 'react';

import { hasToolApprovalCard, ToolApprovalCard } from '../ToolApprovalCard';
import { PermissionApprovalCard } from './PermissionApprovalCard';

// Live and durable tool approvals share this prompt. The server validates scope and execution.
export function PermissionPrompt(props: ComponentProps<typeof PermissionApprovalCard>) {
  const { pending, deciding, dead, canAnswer = true, onDecide, onDismiss } = props;
  if (hasToolApprovalCard(pending)) {
    return (
      <ToolApprovalCard
        key={pending.toolUseId}
        request={pending}
        approvalId={pending.toolUseId}
        actions={{
          disabled: deciding || dead || canAnswer !== true,
          deciding,
          allow: (scope) => {
            // The same latency trace the generic card records, so tool cards stay measured.
            markSessionSwitch(
              beginSessionSwitch(props.sessionId, 'permission'),
              'allow-js-press-handler',
            );
            onDecide(pending.toolUseId, {
              behavior: 'allow',
              ...(scope === undefined ? {} : { scope }),
            });
          },
          decide: (decision) => onDecide(pending.toolUseId, decision),
        }}
        onDismiss={onDismiss}
      />
    );
  }
  return <PermissionApprovalCard key={pending.toolUseId} {...props} />;
}
