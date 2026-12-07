import { dockerRequestSummary, type PendingPermission } from '@verity/mobile';
import type { ComponentProps } from 'react';

import { DockerApprovalCard } from './DockerApprovalCard';
import { SecretApprovalCard } from './SecretApprovalCard';

type Request = Pick<PendingPermission, 'tool' | 'input' | 'secretSource'>;
type Props = Pick<ComponentProps<typeof SecretApprovalCard>, 'actions' | 'onDismiss'> & {
  request: Request;
};

/** Whether a pending request has a card of its own rather than the generic prompt. A Docker
 *  request the app cannot read falls back to the generic prompt, which shows its raw input. */
export function hasToolApprovalCard(request: Request): boolean {
  return (
    request.tool === 'verity_http_request' ||
    request.tool === 'verity_secret_run' ||
    (request.tool === 'verity_docker' && dockerRequestSummary(request.input) !== null)
  );
}

/** The dedicated approval card for a brokered secret or a `verity_docker` request. */
export function ToolApprovalCard({ request, actions, onDismiss }: Props) {
  const docker = request.tool === 'verity_docker' ? dockerRequestSummary(request.input) : null;
  if (docker !== null)
    return <DockerApprovalCard summary={docker} actions={actions} onDismiss={onDismiss} />;
  return <SecretApprovalCard request={request} actions={actions} onDismiss={onDismiss} />;
}
