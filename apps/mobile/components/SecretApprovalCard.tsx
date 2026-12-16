import type { AgentEvent } from '@verity/events';
import {
  brokeredAuthSentence,
  brokeredHttpSummary,
  permissionSummary,
  plaintextReasonSentence,
  secretDeliveryOf,
  secretPlaintextEntries,
  secretDestinationOffer,
  secretGrantScopes,
  spellOutBidiControls,
  trustedCliCommandLine,
  trustedCliInjectionSummary,
  trustedCliSummary,
  type PendingPermission,
  type SecretDeliveryEntry,
  type StandingSecretGrantScope,
  type TrustedCliSummary,
} from '@verity/mobile';
import { useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { approvalIcon, approvalLeading } from './approval/approvalLeading';
import { verdictLeading } from './network/firewallLeading';
import { PermissionRequestDetails } from './session/PermissionRequestDetails';
import { SecretDestinationRemember, useMayRememberDestination } from './SecretDestinationRemember';
import type { ReopenableStatus } from '../hooks/useReopenableSecretApprovals';
import {
  ApprovalCard,
  ApprovalFlow,
  ApprovalFact,
  ApprovalFacts,
  ApprovalNote,
  Button,
  HintBox,
  Text,
  type ApprovalAction,
} from './ui';

type Request = Pick<PendingPermission, 'tool' | 'input' | 'secretSource'>;

/**
 * Where the secrets come from, in words. A call reading several Doppler bindings arrives
 * as a list without a config; secrets stored in Verity arrive as `builtin`, with an
 * empty project when no Doppler binding is among the sources.
 */
function secretSourceLabel(source: Request['secretSource']): string | undefined {
  if (source === undefined) return undefined;
  const doppler =
    source.project === ''
      ? undefined
      : source.config === ''
        ? `Doppler · ${source.project}`
        : `Doppler · ${source.project}, ${source.config}`;
  if (source.builtin) return doppler ? `Stored in Verity and from ${doppler}` : 'Stored in Verity';
  return doppler === undefined ? undefined : `From ${doppler}`;
}

/** Plain words read better than quoted tokens. Quotes stay whenever a token could blur
 *  where one argument ends and the next begins, so the approved command stays exact. */
// Printable ASCII only: blank-looking characters elsewhere (U+3164, U+2800, U+200B)
// would let one argument read as several.
const PLAIN_TOKEN = /^[A-Za-z0-9._,:=@+%/-]+$/;

function readableCommand(summary: TrustedCliSummary): string {
  return summary.command.every((token) => PLAIN_TOKEN.test(token))
    ? spellOutValue(summary.command.join(' '))
    : spellOutValue(trustedCliCommandLine(summary));
}
/**
 * One value of the flow (an alias, its source, the destination) on the lines it really has.
 * Nothing caps these lines any more, so a newline or separator inside an agent-supplied
 * alias would draw a line that reads like another part of the card. Spell those out, as
 * `spellOutBidiControls` does for the controls that reorder text.
 */
function spellOutValue(text: string): string {
  return spellOutBidiControls(text).replace(
    /[\p{Cc}\u2028\u2029]/gu,
    (char) => `<U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`,
  );
}
type Decision = NonNullable<Extract<AgentEvent, { t: 'notice' }>['secretApproval']>['decision'];

const labels: Record<Decision, string> = {
  once: 'Allowed once',
  session: 'Allowed for this session',
  project: 'Allowed in project for 30 days',
  denied: 'Denied',
  save_failed: 'Approval could not be saved',
};

export function SecretApprovalCard({
  request,
  decision,
  actions,
  reopen,
  onDismiss,
  pendingDetails,
  maxHeight,
  title,
  rawCommand,
  sourceDescription,
}: {
  /** Keep a managed server’s literal command intact, including quoting. */
  rawCommand?: string;
  sourceDescription?: string | undefined;
  pendingDetails?: ReactNode;
  maxHeight?: number;
  /** A program Verity starts for itself, such as a dev server, names what it starts. */
  title?: string;
  request: Request;
  decision?: Decision;
  actions?: {
    disabled: boolean;
    deciding: boolean;
    onceOnly?: boolean;
    allowLabel?: string;
    /** A protected secret (ADR 0038): one use, signed with Face ID; nothing to remember. */
    signed?: boolean;
    /** This device cannot approve, such as a browser; only Deny is offered. */
    allowUnavailable?: boolean;
    allow: (scope?: StandingSecretGrantScope) => void;
    /** Allow a card that delivers plaintext, confirming its warning was shown (ADR 0036).
     *  Without it such a card cannot be allowed. */
    allowPlaintext?: () => void;
    /** Allow and store the card's host as its secrets' destination (ADR 0036). */
    allowAndRemember?: () => void;
    deny: () => void;
  };
  /** Offered only for a request the server reports as reopenable: a denied one,
   *  or an approval that was not used in time. */
  reopen?:
    | {
        status: ReopenableStatus;
        working: boolean;
        disabled: boolean;
        error: string | undefined;
        onPress: () => void;
      }
    | undefined;
  /** Hides a waiting request from above the composer. It decides nothing. */
  onDismiss?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = decision === undefined;
  const isHttp = request.tool === 'verity_http_request';
  const http = isHttp ? brokeredHttpSummary(request.input) : null;
  const cli = isHttp ? null : trustedCliSummary(request.input);
  // A host the Server offers to remember, only where the caller can send that decision.
  const offer =
    pending && actions?.allowAndRemember !== undefined && actions.signed !== true
      ? secretDestinationOffer(request.input)
      : null;
  const mayRemember = useMayRememberDestination(offer);
  const [remember, setRemember] = useState(false);
  const remembering = remember && mayRemember === true;
  // How each secret reaches the program, as the Server reports it for a command.
  const delivery = cli
    ? secretDeliveryOf(
        (request.input as { secretDelivery?: unknown }).secretDelivery,
        cli.secrets.map((secret) => secret.secretAlias),
      )
    : null;
  // A report this app cannot read may hold plaintext it would not warn about: deny only.
  const unreadable = delivery === 'unreadable';
  const reported = delivery === 'unreadable' ? null : delivery;
  const exposed = secretPlaintextEntries(delivery);
  const plaintext = exposed.length > 0;
  const mixed = plaintext && exposed.length !== reported?.length;
  const separate =
    reported?.some((entry) => entry.delivery === 'placeholder') ||
    new Set(exposed.map((entry) => entry.reason)).size > 1;
  const share = mixed
    ? 'Share once'
    : exposed.length === 2
      ? 'Share both once'
      : exposed.length === 1
        ? 'Share once'
        : 'Share all once';
  // Remembering is a one-off approval of its own, and plaintext is only ever allowed once;
  // otherwise the usual choices stay.
  const scopes =
    remembering || plaintext || unreadable || actions?.signed === true
      ? []
      : secretGrantScopes(request.tool);
  const aliases = http
    ? [http.secretAlias]
    : (cli?.secrets.map((secret) => secret.secretAlias) ?? []);
  const sourceLabel = sourceDescription ?? secretSourceLabel(request.secretSource);
  const destination = http?.host;
  const transfer = http?.auth.kind === 'jwt' ? 'Signs with this key' : 'Signs in with this secret';
  // Only a renamed or file-delivered secret needs its own line; "X as X" says nothing.
  const renamed = cli?.secrets.some(
    (secret) => secret.injection === 'file' || secret.env !== secret.secretAlias,
  );
  const pinned = actions !== undefined;
  const subject = title ?? (isHttp ? 'a web request' : 'a program');
  const allowLabel = `${
    plaintext
      ? actions?.signed && actions.allowLabel !== undefined
        ? 'Share credentials'
        : share
      : remembering
        ? 'Allow and remember'
        : (actions?.allowLabel ?? 'Allow once')
  }${actions?.signed ? ' with Face ID' : ''}`;
  const decisions: ApprovalAction[] = actions
    ? [
        { label: 'Deny', icon: 'x', disabled: actions.disabled, onPress: actions.deny },
        ...(actions.allowUnavailable
          ? []
          : [
              {
                label: allowLabel,
                variant: 'primary' as const,
                icon: 'check' as const,
                disabled:
                  actions.disabled ||
                  unreadable ||
                  (plaintext && actions.allowPlaintext === undefined),
                loading: actions.deciding,
                onPress: () =>
                  plaintext
                    ? actions.allowPlaintext?.()
                    : remembering && actions.allowAndRemember
                      ? actions.allowAndRemember()
                      : actions.allow(),
              },
            ]),
      ]
    : reopen
      ? [
          {
            label: 'Review again',
            accessibilityHint: 'Asks you to decide again. It does not run the action.',
            icon: 'rotate-ccw',
            loading: reopen.working,
            disabled: reopen.disabled,
            onPress: reopen.onPress,
          },
        ]
      : [];
  const wider: ApprovalAction[] =
    actions && !actions.onceOnly
      ? [
          ...(scopes.includes('session')
            ? [
                {
                  label: 'Allow this session',
                  disabled: actions.disabled,
                  onPress: () => actions.allow('session'),
                },
              ]
            : []),
          ...(scopes.includes('project')
            ? [
                {
                  label: 'Allow in project for 30 days',
                  disabled: actions.disabled,
                  onPress: () => actions.allow('project'),
                },
              ]
            : []),
        ]
      : [];
  // The command is authoritative. Avoid guessing an intent from a tool name.
  const program = cli ? spellOutValue(cli.executable.split('/').pop() || cli.executable) : '';
  const historySummary = pending
    ? undefined
    : cli
      ? cli.command.every((token) => PLAIN_TOKEN.test(token))
        ? [program, ...cli.command.slice(1)].join(' ')
        : readableCommand(cli)
      : http
        ? spellOutValue(`${http.method} ${http.host}${http.path}`)
        : undefined;
  const technical = expanded || !pending;
  const toggleLabel = expanded ? 'Hide technical details' : 'Show technical details';
  return (
    <ApprovalCard
      key={pending ? 'pending' : 'answered'}
      historySummary={historySummary}
      collapsible={pending ? pinned && !cli : historySummary !== undefined}
      leading={
        pending
          ? approvalLeading(request.tool)
          : verdictLeading(
              approvalIcon(request.tool),
              decision === 'denied' || decision === 'save_failed' ? 'denied' : 'allowed',
            )
      }
      title={title ?? (cli ? 'Credentials' : permissionSummary(request.tool, request.input).title)}
      subtitle={
        http
          ? spellOutValue(`Web request · ${http.host}`)
          : cli
            ? undefined
            : sourceLabel !== undefined
              ? spellOutValue(sourceLabel)
              : undefined
      }
      status={
        pending
          ? plaintext && !title
            ? { intent: 'needsSetup', label: 'One run' }
            : undefined
          : {
              intent: decision === 'denied' || decision === 'save_failed' ? 'needsSetup' : 'ready',
              label: reopen?.status === 'expired' ? 'Not used in time' : labels[decision],
            }
      }
      attention={pending}
      pinned={pinned}
      maxHeight={maxHeight}
      bodyTestID={pinned ? 'secret-approval-body' : undefined}
      alertLabel={pending ? `Approval required for ${subject}` : undefined}
      onDismiss={onDismiss}
      actions={decisions}
      moreActions={wider}
      footer={
        <>
          {pending && rawCommand === undefined ? pendingDetails : null}
          {/* Outside the scrolling body, so a warning stays in view next to its button. */}
          {pending && reported !== null ? <PlaintextWarning entries={reported} /> : null}
          {pending && unreadable ? (
            <HintBox
              title="Update the app"
              message="This version cannot read how the secrets reach the program, so it cannot allow this request."
            />
          ) : null}
          {offer !== null && mayRemember !== undefined ? (
            <SecretDestinationRemember
              offer={offer}
              mayRemember={mayRemember}
              remember={remember}
              onRememberChange={setRemember}
              disabled={actions?.disabled ?? true}
            />
          ) : null}
          {reopen?.error ? <Text tone="attention">{reopen.error}</Text> : null}
        </>
      }
    >
      {pending && rawCommand !== undefined ? pendingDetails : null}
      {cli ? (
        <ApprovalFacts>
          {pending ? (
            <ApprovalFact
              icon="terminal"
              label={rawCommand === undefined ? readableCommand(cli) : spellOutValue(rawCommand)}
              accessibilityLabel={toggleLabel}
              expanded={expanded}
              onPress={() => setExpanded(!expanded)}
            />
          ) : (
            <Text variant="code" selectable>
              {readableCommand(cli)}
            </Text>
          )}
          {separate && reported ? (
            reported
              .filter((entry) => !pending || !pinned || !mixed || entry.delivery === 'placeholder')
              .map((entry) => (
                <ApprovalFact
                  key={entry.reference}
                  icon={entry.delivery === 'placeholder' ? 'shield' : 'lock'}
                  label={spellOutValue(entry.reference)}
                  identifiers
                  detail={
                    entry.delivery === 'placeholder'
                      ? spellOutValue(`Placeholder → ${entry.destinations.join(', ')}`)
                      : entry.reason === 'requested'
                        ? 'Direct access requested despite destination limits'
                        : 'Direct access · Can be read and copied'
                  }
                />
              ))
          ) : (
            <ApprovalFact
              icon="lock"
              identifiers
              label={[...new Set(aliases)].map(spellOutValue).join('\n')}
              detail={sourceLabel && spellOutValue(sourceLabel)}
            />
          )}
          {sourceLabel && separate && reported ? (
            <Text variant="footnote" tone="muted">
              {spellOutValue(sourceLabel)}
            </Text>
          ) : null}
        </ApprovalFacts>
      ) : destination === undefined ? (
        <>
          {sourceLabel !== undefined ? (
            <Text variant="footnote" tone="muted" selectable>
              {spellOutBidiControls(sourceLabel)}
            </Text>
          ) : null}
          <PermissionRequestDetails input={request.input} inline={actions !== undefined} />
        </>
      ) : (
        <ApprovalFlow
          from={{
            icon: 'key',
            title: (
              <Text variant="bodySmall" style={styles.emphasis} selectable>
                {spellOutValue(aliases.join(', '))}
              </Text>
            ),
            detail:
              sourceLabel !== undefined ? (
                <Text variant="footnote" tone="muted" selectable>
                  {spellOutValue(sourceLabel)}
                </Text>
              ) : undefined,
          }}
          to={{
            icon: 'globe',
            title: (
              <Text variant="bodySmall" style={styles.emphasis} selectable>
                {spellOutValue(destination)}
              </Text>
            ),
            detail: http ? (
              <Text variant="footnote" tone="muted" selectable>
                {transfer}
              </Text>
            ) : undefined,
          }}
        />
      )}
      {http || (cli && technical) ? (
        <View style={styles.details}>
          {pending && http ? (
            <Text variant="subtitle" tone="default">
              {spellOutValue(
                `Verity ${http.auth.kind === 'jwt' ? 'signs a request' : 'signs in'} to ${http.host} for the agent. The agent sees the answer, never the secret.`,
              )}
            </Text>
          ) : null}

          {!cli && pending ? (
            <Button
              label={toggleLabel}
              variant="text"
              size="small"
              icon={expanded ? 'chevron-up' : 'chevron-down'}
              onPress={() => setExpanded(!expanded)}
            />
          ) : null}
          {technical ? (
            <DetailsBox pinned={actions !== undefined}>
              {http ? (
                <>
                  <Text variant="code" style={styles.compactCode} selectable>
                    {http.method} {http.host}
                    {http.path}
                  </Text>
                  {http.body !== null ? (
                    <Text variant="code" style={styles.compactCode} selectable>
                      {spellOutBidiControls(http.body)}
                    </Text>
                  ) : null}
                  <Text variant="subtitle" tone="default" selectable>
                    {brokeredAuthSentence(http)}
                  </Text>
                </>
              ) : cli ? (
                <>
                  {pending ? (
                    <Text variant="code" style={styles.compactCode} selectable>
                      {spellOutValue(rawCommand ?? trustedCliCommandLine(cli))}
                    </Text>
                  ) : null}
                  {!separate && exposed[0] ? (
                    <Text variant="subtitle" tone="muted">
                      {exposed.length === 1
                        ? plaintextReasonSentence(exposed[0].reason)
                        : exposed[0].reason === 'requested'
                          ? 'The agent requested direct access despite destination limits.'
                          : exposed[0].reason === 'no_destinations'
                            ? 'No destinations are set for these credentials.'
                            : 'The request gives the program direct access to these credentials.'}
                    </Text>
                  ) : (
                    exposed.map((entry) => (
                      <Text key={entry.reference} variant="subtitle" tone="muted">
                        {spellOutValue(
                          `${entry.reference} · ${plaintextReasonSentence(entry.reason)}`,
                        )}
                      </Text>
                    ))
                  )}
                  {renamed ? (
                    <Text variant="subtitle" tone="default" selectable>
                      {spellOutValue(trustedCliInjectionSummary(cli))}
                    </Text>
                  ) : null}
                  {cli.entryScript ? (
                    <Text variant="subtitle" tone="default" selectable>
                      {spellOutBidiControls(
                        `Entry script: ${cli.entryScript.path} (SHA-256 ${cli.entryScript.sha256}, ${cli.entryScript.loading} loading)`,
                      )}
                    </Text>
                  ) : null}
                </>
              ) : null}
            </DetailsBox>
          ) : null}
        </View>
      ) : null}

      {pending && cli && delivery === null && pendingDetails === undefined ? (
        <ApprovalNote>The program gets the secret itself, not just the result.</ApprovalNote>
      ) : null}
    </ApprovalCard>
  );
}

function PlaintextWarning({ entries }: { entries: readonly SecretDeliveryEntry[] }) {
  const exposed = secretPlaintextEntries(entries);
  if (!exposed.length) return null;
  const mixed = exposed.length !== entries.length;
  if (mixed)
    return (
      <>
        <Text variant="subtitle" tone="attention" accessibilityRole="alert">
          The program can read the credentials below and keep a copy.
        </Text>
        <ScrollView nestedScrollEnabled style={styles.accessList}>
          {exposed.map((entry) => (
            <View key={entry.reference}>
              <Text variant="footnote" selectable>
                {spellOutValue(entry.reference)}
              </Text>
              <Text variant="footnote" tone="attention">
                {entry.reason === 'requested'
                  ? 'Direct access requested despite destination limits'
                  : 'Direct access · Can be read and copied'}
              </Text>
            </View>
          ))}
        </ScrollView>
      </>
    );
  const what =
    exposed.length === 1
      ? 'this credential'
      : exposed.length === 2
        ? 'both credentials'
        : 'all credentials';
  return (
    <Text variant="subtitle" tone="attention" accessibilityRole="alert">
      {exposed.some((entry) => entry.reason === 'requested')
        ? 'Direct access requested despite destination limits. '
        : ''}
      {`The program can read ${what} and keep a copy.`}
    </Text>
  );
}

// Only the card with actions is pinned above the composer; the transcript's copy scrolls
// with the transcript and keeps its plain layout.
// Pinned, the whole body already scrolls: a second scroll box inside it would trap the
// swipe meant for the buttons below.
function DetailsBox({ pinned, children }: { pinned: boolean; children: ReactNode }) {
  return pinned ? (
    <View style={[styles.detailInline, styles.detailContent]}>{children}</View>
  ) : (
    <ScrollView
      nestedScrollEnabled
      style={styles.detailScroll}
      contentContainerStyle={styles.detailContent}
    >
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  emphasis: { fontFamily: theme.fonts.semibold },
  compactCode: {
    fontSize: theme.typography.subtitle.fontSize,
    lineHeight: theme.typography.subtitle.lineHeight,
  },
  details: { alignItems: 'flex-start', gap: theme.spacing.sm },
  accessList: { maxHeight: 100, flexGrow: 0 },
  detailScroll: { alignSelf: 'stretch', maxHeight: 220 },
  detailInline: { alignSelf: 'stretch' },
  detailContent: { gap: theme.spacing.sm },
}));
