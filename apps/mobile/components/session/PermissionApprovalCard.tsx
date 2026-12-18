import {
  beginSessionSwitch,
  briefingExtent,
  calendarChangeSummary,
  diagnosticsApprovalSummary,
  EXIT_PLAN_MODE_CAVEAT,
  exitPlanModeSummary,
  gmailSendSummary,
  KNOWLEDGE_PUBLISH_EXPLANATION,
  knowledgePublishSummary,
  listSessionsSentence,
  listSessionsSummary,
  markSessionSwitch,
  matrixSendSummary,
  packageInstallDecision,
  packageInstallSummary,
  permissionSummary,
  planningToolName,
  publishProgressSummary,
  readableFields,
  recentSessionMessagesSummary,
  schedulingApprovalSummary,
  schedulingCardDecision,
  schedulingCardEdit,
  sessionHandoffCaveats,
  sessionHandoffSummary,
  sessionProgressSummary,
  sessionSwitchTiming,
  spellOutBidiControls,
  toolCallView,
  type PendingPermission,
  type PermissionDecision,
  type SchedulingCardEdit,
  type SwitchTiming,
} from '@verity/mobile';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { approvalLeading } from '../approval/approvalLeading';
import { SchedulingApprovalEditor } from '../SchedulingApprovalEditor';
import {
  ApprovalCard,
  ApprovalFacts,
  ApprovalFact,
  ApprovalFlow,
  ApprovalNote,
  Button,
  Text,
  type ApprovalAction,
} from '../ui';
import { MatrixSendPreview } from '../ui/MatrixSendPreview';
import { GmailSendPreview } from './GmailSendPreview';
import { PermissionRequestDetails } from './PermissionRequestDetails';
import { PermissionRequestPreview } from './PermissionRequestPreview';

/** Text a person reads as a sentence of the card. */
function Line({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return (
    <Text variant={muted ? 'subtitle' : 'bodySmall'} tone={muted ? 'muted' : undefined} selectable>
      {children}
    </Text>
  );
}

type PackageSummary = NonNullable<ReturnType<typeof packageInstallSummary>>;

function PackageRequest({ request, input }: { request: PackageSummary; input: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PackageFacts request={request} expanded={open} onPress={() => setOpen(!open)} />
      {open ? <PermissionRequestDetails input={input} inline /> : null}
    </>
  );
}

function PackageFacts({
  request,
  expanded,
  onPress,
}: {
  request: PackageSummary;
  expanded: boolean;
  onPress: () => void;
}) {
  const disclosure = {
    expanded,
    onPress,
    accessibilityLabel: expanded ? 'Hide install details' : 'Show install details',
  };
  const { exception, command } = request;
  if (exception !== null) {
    const single = exception.packages.length === 1 ? exception.packages[0] : undefined;
    const at = single?.lastIndexOf('@') ?? -1;
    const split = single !== undefined && at > 0 && at < single.length - 1;
    const label = split ? single.slice(0, at) : exception.packages.join('\n');
    const detail = split
      ? `Version ${single.slice(at + 1)} · ${exception.command}`
      : exception.command;
    return (
      <ApprovalFacts>
        <ApprovalFact
          icon="box"
          {...disclosure}
          label={spellOutBidiControls(label)}
          detail={spellOutBidiControls(detail)}
        />
        <ApprovalFact
          icon="clock"
          label={`Released less than ${exception.days} days ago`}
          detail={
            exception.waitEnds === null
              ? 'This installation only'
              : `Wait ends ${exception.waitEnds}`
          }
        />
      </ApprovalFacts>
    );
  }
  if (request.supported)
    return (
      <ApprovalFacts>
        <ApprovalFact
          icon="clock"
          {...disclosure}
          label="Wait 3 days after release"
          detail="For new package versions across this project"
        />
        <ApprovalFact icon="shield" label="Why wait?" detail="More time to spot unsafe packages." />
        <ApprovalFact
          icon="terminal"
          label={spellOutBidiControls(command)}
          detail="Either choice allows this installation."
        />
      </ApprovalFacts>
    );
  return (
    <ApprovalFacts>
      <ApprovalFact icon="terminal" {...disclosure} label={spellOutBidiControls(command)} />
      <ApprovalFact icon="alert-circle" label={spellOutBidiControls(request.explanation)} />
    </ApprovalFacts>
  );
}

/** The fields behind a summary, for a reader who wants every one of them. */
function AllDetails({ input }: { input: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.details}>
      <Button
        label={open ? 'Hide all details' : 'Show all details'}
        variant="text"
        size="small"
        icon={open ? 'chevron-up' : 'chevron-down'}
        onPress={() => setOpen(!open)}
      />
      {open ? <PermissionRequestDetails input={input} inline /> : null}
    </View>
  );
}

/**
 * The approval card for every tool without a card of its own
 * (`ToolApprovalCard` covers secrets and Docker). Live and durable tool
 * approvals share it; the server validates scope and execution.
 *
 * Its title comes from `permissionSummary`, as Home's does, so one request
 * never reads two ways. Below it each known tool is worded by its summariser,
 * and anything else lists its fields in words — never as JSON.
 */
export function PermissionApprovalCard({
  sessionId,
  pending,
  deciding,
  dead,
  approvedForDelivery = false,
  canAnswer = true,
  onDecide,
  onDismiss,
}: {
  sessionId: string;
  pending: PendingPermission;
  /** Answering runs or refuses the agent's step, so it needs Execute; `null`
   *  while the person's rights are still being read. */
  canAnswer?: boolean | null;
  /** Hides the waiting card from above the composer. */
  onDismiss?: (() => void) | undefined;
  /** A decision POST for THIS prompt is in flight — disable the buttons + spin. */
  deciding: boolean;
  /** Session can't be resumed (worktree gone) — the prompt is inert. */
  dead: boolean;
  /** The decision was saved, but the target has not accepted the turn yet. */
  approvedForDelivery?: boolean;
  onDecide: (toolUseId: string, decision: PermissionDecision) => void;
}) {
  const { tool, input } = pending;
  const view = toolCallView({
    name: tool,
    state: 'running',
    input,
    createdAt: pending.createdAt,
    startedAt: pending.createdAt,
    completedAt: null,
    description: null,
  });
  const allowTiming = useRef<SwitchTiming | undefined>(undefined);
  useEffect(() => {
    if (deciding) markSessionSwitch(allowTiming.current, 'allow-spinner-react-commit');
  }, [deciding]);
  const active = !deciding && !dead;

  const packageInstall = tool === 'verity_package_install' ? packageInstallSummary(input) : null;
  const isKnowledge = tool === 'verity_knowledge';
  const knowledge = isKnowledge ? knowledgePublishSummary(input) : null;
  const isPresentPlan = planningToolName(tool) === 'verity_present_plan';
  const exitPlan = tool === 'ExitPlanMode' ? exitPlanModeSummary(input) : null;
  const handoff = tool === 'verity_session_handoff' ? sessionHandoffSummary(input) : null;
  const listing = tool === 'verity_list_sessions' ? listSessionsSummary(input) : null;
  const progress = tool === 'verity_session_progress' ? sessionProgressSummary(input) : null;
  const publish = tool === 'verity_publish_session_progress' ? publishProgressSummary(input) : null;
  const recent =
    tool === 'verity_recent_session_messages' ? recentSessionMessagesSummary(input) : null;
  const matrix = tool === 'verity_matrix' ? matrixSendSummary(input) : null;
  const gmail = tool === 'verity_gmail' ? gmailSendSummary(input) : null;
  const calendar = tool === 'verity_google_calendar' ? calendarChangeSummary(input) : null;
  const scheduling = tool === 'verity_scheduling' ? schedulingApprovalSummary(input) : null;
  const fields =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined;
  // The server names the projects whose knowledge this turn read before it asked to send.
  const knowledgeFrom = Array.isArray(fields?.knowledgeFrom)
    ? fields.knowledgeFrom.filter((name): name is string => typeof name === 'string')
    : [];
  const linked =
    tool === 'verity_send_session_message' &&
    typeof fields?.targetSessionId === 'string' &&
    typeof fields.message === 'string'
      ? { target: fields.targetSessionId, message: fields.message }
      : null;
  const googleAccount = fields?.googleAccount;
  const googleAccountEmail =
    typeof googleAccount === 'object' &&
    googleAccount !== null &&
    'email' in googleAccount &&
    typeof googleAccount.email === 'string'
      ? googleAccount.email
      : null;

  const schedulingEditable = scheduling?.editable ?? null;
  // Keyed by the prompt, so edits never carry over to the next request's card.
  const [schedulingDraft, setSchedulingDraft] = useState<{
    toolUseId: string;
    edit: SchedulingCardEdit;
    error?: string;
  }>();
  const schedulingEdit =
    schedulingEditable === null
      ? null
      : schedulingDraft?.toolUseId === pending.toolUseId
        ? schedulingDraft.edit
        : schedulingCardEdit(schedulingEditable);

  // A known tool whose summariser could not read this input: its fields in words,
  // with what the tool does regardless of the input.
  const unread =
    (tool === 'verity_session_handoff' && handoff === null) ||
    (tool === 'verity_send_session_message' && linked === null) ||
    (tool === 'verity_list_sessions' && listing === null) ||
    (tool === 'verity_session_progress' && progress === null) ||
    (tool === 'verity_publish_session_progress' && publish === null) ||
    (tool === 'verity_recent_session_messages' && recent === null) ||
    (tool === 'verity_matrix' && matrix === null) ||
    (tool === 'verity_gmail' && gmail === null) ||
    (tool === 'verity_google_calendar' && calendar === null) ||
    (tool === 'verity_scheduling' && scheduling === null) ||
    (isKnowledge && knowledge === null) ||
    (tool === 'ExitPlanMode' && exitPlan === null);
  const unreadCaveat = !unread
    ? null
    : isKnowledge
      ? KNOWLEDGE_PUBLISH_EXPLANATION
      : tool === 'ExitPlanMode'
        ? EXIT_PLAN_MODE_CAVEAT
        : tool === 'verity_session_handoff'
          ? sessionHandoffCaveats(null)
          : tool === 'verity_list_sessions'
            ? listSessionsSentence(null)
            : null;

  const worded =
    !unread &&
    (isPresentPlan ||
      [
        exitPlan,
        packageInstall,
        knowledge,
        linked,
        handoff,
        listing,
        progress,
        publish,
        recent,
        calendar,
        scheduling,
        matrix,
        gmail,
      ].some((parsed) => parsed !== null));
  const summary = permissionSummary(tool, input, { approvedForDelivery });
  const readable = useMemo(() => readableFields(input), [input]);
  const coordination = tool === 'verity_session_coordinate';
  const subtitle =
    coordination || packageInstall !== null
      ? undefined
      : linked !== null
        ? spellOutBidiControls(`To ${linked.target}`)
        : handoff !== null
          ? undefined
          : knowledge !== null
            ? 'Global Knowledge'
            : publish !== null
              ? publish.outcome
              : googleAccountEmail !== null
                ? spellOutBidiControls(`Google account: ${googleAccountEmail}`)
                : tool === 'ExitPlanMode'
                  ? 'Plan · the agent then starts changing files'
                  : isPresentPlan
                    ? 'Plan · does not approve implementation'
                    : tool === 'verity_diagnostics' &&
                        diagnosticsApprovalSummary(input) !== null &&
                        summary.lines[0] !== undefined
                      ? `Read only · ${summary.lines[0].text}`
                      : summary.lines.length === 0
                        ? `${String(readable.length)} ${readable.length === 1 ? 'detail' : 'details'}`
                        : undefined;

  const allow = (): void => {
    if (!active) return;
    if (
      allowTiming.current !== sessionSwitchTiming(sessionId, 'permission') ||
      allowTiming.current?.phases.some((p) => p.phase === 'allow-js-press-handler')
    )
      allowTiming.current = undefined;
    allowTiming.current ??= beginSessionSwitch(sessionId, 'permission');
    markSessionSwitch(allowTiming.current, 'allow-js-press-handler');
    if (schedulingEditable !== null && schedulingEdit !== null) {
      const decision = schedulingCardDecision(schedulingEditable, schedulingEdit);
      if ('error' in decision) {
        setSchedulingDraft({
          toolUseId: pending.toolUseId,
          edit: schedulingEdit,
          error: decision.error,
        });
        return;
      }
      onDecide(pending.toolUseId, { behavior: 'allow', ...decision });
      return;
    }
    onDecide(
      pending.toolUseId,
      packageInstall !== null
        ? packageInstallDecision(packageInstall.supported, 'primary')
        : { behavior: 'allow' },
    );
  };
  const deny = (): void => {
    if (!active) return;
    onDecide(
      pending.toolUseId,
      packageInstall !== null
        ? packageInstallDecision(packageInstall.supported, 'secondary')
        : { behavior: 'deny' },
    );
  };

  const allowLabel =
    packageInstall !== null
      ? packageInstall.allowLabel
      : isKnowledge
        ? knowledge?.replacesExisting
          ? 'Save changes'
          : 'Publish to Global'
        : approvedForDelivery
          ? 'Retry delivery'
          : publish !== null
            ? 'Share'
            : tool === 'ExitPlanMode'
              ? 'Approve plan'
              : isPresentPlan
                ? 'Show plan'
                : 'Allow once';
  const denyLabel = packageInstall?.denyLabel ?? (approvedForDelivery ? 'Cancel' : 'Deny');
  const actions: ApprovalAction[] =
    canAnswer === true
      ? [
          {
            label: denyLabel,
            ...(packageInstall === null ? { icon: 'x' as const } : {}),
            disabled: !active,
            accessibilityLabel:
              packageInstall?.denyLabel ??
              `${approvedForDelivery ? 'Cancel' : 'Deny'} ${view.title}`,
            onPress: deny,
          },
          {
            label: allowLabel,
            variant: 'primary',
            icon: 'check',
            disabled: !active,
            loading: deciding,
            accessibilityLabel:
              packageInstall !== null
                ? packageInstall.allowLabel
                : isKnowledge
                  ? knowledge?.replacesExisting
                    ? 'Save changes to Global Knowledge'
                    : 'Publish to Global Knowledge'
                  : `${approvedForDelivery ? 'Retry delivery of' : 'Allow'} ${view.title}`,
            onPressIn: (timestamp) => {
              allowTiming.current = beginSessionSwitch(sessionId, 'permission');
              markSessionSwitch(allowTiming.current, 'allow-js-touch-start', timestamp);
              markSessionSwitch(allowTiming.current, 'allow-js-press-in');
            },
            onPress: allow,
          },
        ]
      : [];

  return (
    <ApprovalCard
      key={pending.toolUseId}
      pinned
      leading={approvalLeading(tool)}
      collapsible={packageInstall === null && handoff === null}
      title={
        coordination && fields?.operation === 'start'
          ? 'Start linked session?'
          : coordination && fields?.operation === 'link'
            ? 'Link sessions?'
            : handoff
              ? 'Send briefing?'
              : summary.title
      }
      subtitle={subtitle}
      status={
        approvedForDelivery
          ? { intent: 'transient', label: 'Delivery pending' }
          : packageInstall !== null
            ? {
                intent: 'needsSetup',
                label:
                  packageInstall.exception !== null
                    ? 'Once'
                    : packageInstall.supported
                      ? 'Project'
                      : 'Safety',
              }
            : undefined
      }
      onDismiss={onDismiss}
      alertLabel={
        packageInstall !== null
          ? `${summary.title}. ${spellOutBidiControls(packageInstall.command)}. ${spellOutBidiControls(packageInstall.explanation)} ${packageInstall.denyLabel} or ${packageInstall.allowLabel}.`
          : isKnowledge
            ? `${summary.title} ${KNOWLEDGE_PUBLISH_EXPLANATION}`
            : `${summary.title} Allow or deny.`
      }
      testID="permission-approval-card"
      actions={actions}
      footer={
        canAnswer === false ? (
          <Text variant="subtitle" tone="muted">
            Someone who can run sessions in this project answers this.
          </Text>
        ) : packageInstall && packageInstall.exception === null ? (
          <Text variant="subtitle" tone="muted">
            {packageInstall.supported ? '“No delay”' : '“Install anyway”'} stops future delay setup
            prompts for all package managers in this project.
          </Text>
        ) : undefined
      }
    >
      {isPresentPlan ? (
        <ApprovalNote>
          The agent wants to show you a plan for review. This does not approve implementation.
        </ApprovalNote>
      ) : exitPlan !== null ? (
        <>
          <Line>{spellOutBidiControls(exitPlan.plan)}</Line>
          <ApprovalNote icon="alert-circle">{EXIT_PLAN_MODE_CAVEAT}</ApprovalNote>
        </>
      ) : packageInstall !== null ? (
        <PackageRequest request={packageInstall} input={input} />
      ) : knowledge !== null ? (
        <>
          <ApprovalFlow
            from={{
              icon: 'book-open',
              title: <Line>{spellOutBidiControls(knowledge.source)}</Line>,
              detail: (
                <Text variant="footnote" tone="muted">
                  This project
                </Text>
              ),
            }}
            to={{
              icon: 'globe',
              title: <Line>{spellOutBidiControls(knowledge.destination)}</Line>,
              detail: (
                <Text variant="footnote" tone="muted">
                  Global Knowledge
                </Text>
              ),
            }}
          />
          <ApprovalNote>{KNOWLEDGE_PUBLISH_EXPLANATION}</ApprovalNote>
          {knowledge.replacesExisting ? (
            <Line muted>
              Saves the project version as the updated global file. Agents in every project can use
              the updated content.
            </Line>
          ) : null}
        </>
      ) : linked !== null ? (
        <>
          <ApprovalFlow
            from={{ icon: 'message-square', title: <Line>This session</Line> }}
            to={{
              icon: 'message-circle',
              title: <Line>{spellOutBidiControls(linked.target)}</Line>,
            }}
          />
          <Line>{spellOutBidiControls(linked.message)}</Line>
          <ApprovalNote>
            {approvedForDelivery
              ? 'Already approved. Retry sending this message or cancel it.'
              : 'Allowing sends this message and permits a small further exchange. The next limit asks again.'}
          </ApprovalNote>
        </>
      ) : handoff !== null ? (
        <>
          {/* Keep the exact destination in the scrollable body above the briefing. */}
          <Line>{spellOutBidiControls(`To ${handoff.target}`)}</Line>
          <Text variant="row">{spellOutBidiControls(handoff.title)}</Text>
          {/* The briefing in full: approving turns it into another session's prompt. */}
          <Line muted>{briefingExtent(handoff)}</Line>
          <Line>{spellOutBidiControls(handoff.briefing)}</Line>
          <ApprovalNote>{sessionHandoffCaveats(handoff)}</ApprovalNote>
        </>
      ) : listing !== null ? (
        <ApprovalNote>{listSessionsSentence(listing)}</ApprovalNote>
      ) : progress !== null ? (
        <ApprovalNote>
          {spellOutBidiControls(
            `One on-demand metadata read for session ${progress.sessionId}. No transcript content is returned.`,
          )}
        </ApprovalNote>
      ) : publish !== null ? (
        <>
          <ApprovalFlow
            from={{ icon: 'message-square', title: <Line>This session</Line> }}
            to={{
              icon: 'users',
              title: <Line>Verity and linked sessions</Line>,
              detail: (
                <Text variant="footnote" tone="muted">
                  They read it as this session’s current state
                </Text>
              ),
            }}
          />
          <Line>{spellOutBidiControls(publish.summary)}</Line>
          {publish.blocker !== undefined ? (
            <Line>{spellOutBidiControls(`Blocker: ${publish.blocker}`)}</Line>
          ) : null}
          {publish.requiredDecision !== undefined ? (
            <Line>{spellOutBidiControls(`Needs a decision: ${publish.requiredDecision}`)}</Line>
          ) : null}
          <ApprovalNote icon={publish.outcomeDelivered ? 'check-circle' : 'info'}>
            {publish.explanation}
          </ApprovalNote>
        </>
      ) : recent !== null ? (
        <>
          <Line>{spellOutBidiControls(`Session ${recent.sessionId}`)}</Line>
          <Line muted>
            {spellOutBidiControls(
              `Purpose: ${recent.purpose}. Scope: up to ${String(recent.count)} redacted messages${
                recent.sinceMinutes === undefined
                  ? ''
                  : ` from the last ${String(recent.sinceMinutes)} minutes`
              }${recent.beforeSeq === undefined ? '' : ` before event ${String(recent.beforeSeq)}`}.`,
            )}
          </Line>
          <ApprovalNote>
            Attachments and tool payloads are excluded; recognized credential patterns are redacted,
            but free text may still contain sensitive material. Another page requires a new
            approval.
          </ApprovalNote>
        </>
      ) : calendar !== null ? (
        calendar.details.map((detail, index) => (
          <Line key={index}>{spellOutBidiControls(detail)}</Line>
        ))
      ) : scheduling !== null && scheduling.editable !== null && schedulingEdit !== null ? (
        <>
          <Line>{spellOutBidiControls(scheduling.editable.meeting)}</Line>
          {scheduling.details.slice(1).map((detail, index) => (
            <Line key={index}>{spellOutBidiControls(detail)}</Line>
          ))}
          <SchedulingApprovalEditor
            editable={scheduling.editable}
            edit={schedulingEdit}
            onChange={(edit) => setSchedulingDraft({ toolUseId: pending.toolUseId, edit })}
            error={
              schedulingDraft?.toolUseId === pending.toolUseId ? schedulingDraft.error : undefined
            }
            disabled={!active}
          />
          <Line muted>{spellOutBidiControls(scheduling.scope)}</Line>
        </>
      ) : scheduling !== null ? (
        <>
          {scheduling.details.map((detail, index) => (
            <Line key={index}>{spellOutBidiControls(detail)}</Line>
          ))}
          {scheduling.email === null ? null : (
            <>
              <Line>Subject: {spellOutBidiControls(scheduling.email.subject)}</Line>
              <Line muted>{spellOutBidiControls(scheduling.email.body)}</Line>
            </>
          )}
          <Line muted>{spellOutBidiControls(scheduling.scope)}</Line>
        </>
      ) : matrix !== null ? (
        <MatrixSendPreview summary={matrix} />
      ) : gmail !== null ? (
        <GmailSendPreview summary={gmail} />
      ) : coordination ? (
        <PermissionRequestDetails input={input} inline stacked />
      ) : unread ? (
        <>
          <PermissionRequestDetails input={input} inline />
          {unreadCaveat !== null ? <ApprovalNote>{unreadCaveat}</ApprovalNote> : null}
        </>
      ) : (
        <PermissionRequestPreview tool={tool} input={input} />
      )}
      {knowledgeFrom.length > 0 ? (
        <ApprovalNote icon="alert-circle">
          {spellOutBidiControls(
            `May contain project knowledge from ${knowledgeFrom.join(', ')}, read in this conversation. Check what leaves the project before sending.`,
          )}
        </ApprovalNote>
      ) : null}
      {/* A summary words what matters; every field stays one tap away. The
          fallbacks below already list them all. */}
      {worded && packageInstall === null ? <AllDetails input={input} /> : null}
    </ApprovalCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  details: { alignItems: 'flex-start', alignSelf: 'stretch', gap: theme.spacing.sm },
}));
