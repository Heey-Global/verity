import {
  dockerRequestSummary,
  type DeviceSignedApproval,
  type PendingPermission,
  type PermissionDecision,
} from '@verity/mobile';
import { useCallback, useMemo, type ComponentProps } from 'react';
import { Platform } from 'react-native';

import {
  protectedSecretCard,
  secretUseOf,
  useSignedSecretApproval,
} from '../hooks/useSignedSecretApproval';
import { unreadableSecretApproval } from '../lib/protectedSecrets';
import { DockerApprovalCard } from './DockerApprovalCard';
import { SecretApprovalCard } from './SecretApprovalCard';
import { HintBox } from './ui';

type Request = Pick<PendingPermission, 'tool' | 'input' | 'secretSource'>;
type CardActions = NonNullable<ComponentProps<typeof SecretApprovalCard>['actions']>;
type Props = Pick<ComponentProps<typeof SecretApprovalCard>, 'onDismiss' | 'approvalId'> & {
  request: Request;
  /** `decide` answers the card directly; with it, the card builds the other answers. */
  actions?:
    | (Omit<CardActions, 'deny'> &
        (
          | { deny: () => void; decide?: (decision: PermissionDecision) => void }
          | { deny?: undefined; decide: (decision: PermissionDecision) => void }
        ))
    | undefined;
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
export function ToolApprovalCard({ request, actions, onDismiss, approvalId }: Props) {
  const decide = actions?.decide;
  const { tool, input } = request;
  // Only the brokered secret tools carry one (ADR 0038); a Docker card never signs.
  const secretTool = tool === 'verity_http_request' || tool === 'verity_secret_run';
  const card = useMemo(
    () => (secretTool ? protectedSecretCard(input) : undefined),
    [input, secretTool],
  );
  const use = useCallback(() => secretUseOf(tool, input), [tool, input]);
  const submit = useMemo(
    () =>
      decide === undefined
        ? undefined
        : (deviceApproval: DeviceSignedApproval, options: { plaintext?: boolean }) =>
            decide({
              behavior: 'allow',
              deviceApproval,
              ...(options.plaintext ? { plaintextAcknowledged: true as const } : {}),
            }),
    [decide],
  );
  const signed = useSignedSecretApproval(card, use, submit);
  const unreadable = useMemo(
    () => secretTool && unreadableSecretApproval(input),
    [input, secretTool],
  );
  const docker = request.tool === 'verity_docker' ? dockerRequestSummary(request.input) : null;
  const cardActions: CardActions | undefined =
    actions === undefined
      ? undefined
      : {
          ...actions,
          deny: actions.deny ?? (() => decide?.({ behavior: 'deny' })),
          ...(decide === undefined
            ? {}
            : {
                allowAndRemember: (scope) =>
                  decide({
                    behavior: 'allow',
                    rememberDestination: true,
                    ...(scope ? { scope } : {}),
                  }),
                allowPlaintext: (scope) =>
                  decide({
                    behavior: 'allow',
                    plaintextAcknowledged: true,
                    ...(scope ? { scope } : {}),
                  }),
              }),
          // A card this app cannot read may hide a protected secret: Deny only.
          ...(unreadable ? { allowUnavailable: true } : {}),
          // A protected secret is allowed once, signed on this device (ADR 0038).
          ...(signed.card === undefined
            ? {}
            : {
                signed: true,
                allowUnavailable: signed.unavailable !== undefined,
                deciding: actions.deciding || signed.deciding,
                // Signed and on its way: a Deny now would race the approval.
                disabled: actions.disabled || signed.deciding,
                allow: () => signed.allow(),
                allowPlaintext: () => signed.allow({ plaintext: true }),
                allowAndRemember: undefined,
              }),
        };
  if (docker !== null)
    return <DockerApprovalCard summary={docker} actions={cardActions} onDismiss={onDismiss} />;
  return (
    <>
      <SecretApprovalCard
        request={request}
        approvalId={approvalId}
        actions={cardActions}
        onDismiss={onDismiss}
        pendingDetails={
          unreadable ? (
            <HintBox
              title="Update the app"
              message="This version cannot read how this request's secrets are protected, so it cannot allow it."
            />
          ) : signed.card === undefined ? undefined : signed.unavailable !== undefined ? (
            <HintBox
              title={Platform.OS === 'web' ? 'Approve in the Verity app' : 'Cannot approve here'}
              message={`This secret is protected. ${
                Platform.OS === 'web'
                  ? 'Open this request in the Verity app on a device that approves secrets.'
                  : signed.unavailable
              }`}
            />
          ) : signed.error !== undefined ? (
            <HintBox title="Not approved" message={signed.error} />
          ) : undefined
        }
      />
      {signed.sheet}
    </>
  );
}
