import type { AgentEvent } from '@verity/events';
import {
  brokeredAuthSentence,
  brokeredHttpSummary,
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
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from './Icon';
import { PermissionRequestDetails } from './session/PermissionRequestDetails';
import { SecretDestinationRemember, useMayRememberDestination } from './SecretDestinationRemember';
import type { ReopenableStatus } from '../hooks/useReopenableSecretApprovals';
import { Button, Card, HintBox, IconButton, PinnedScroll, Row, StatusTag, Text } from './ui';
import { tint } from './ui/tint';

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
  title,
}: {
  pendingDetails?: ReactNode;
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
  const { theme } = useUnistyles();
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
  const plaintext = secretPlaintextEntries(delivery).length > 0;
  // Remembering is a one-off approval of its own, and plaintext is only ever allowed once;
  // otherwise the usual choices stay.
  const scopes =
    remembering || plaintext || unreadable || actions?.signed === true
      ? []
      : secretGrantScopes(request.tool);
  const aliases = http
    ? [http.secretAlias]
    : (cli?.secrets.map((secret) => secret.secretAlias) ?? []);
  const sourceLabel = secretSourceLabel(request.secretSource);
  const destination = http?.host ?? (cli ? readableCommand(cli) : undefined);
  const transfer = http?.auth.kind === 'jwt' ? 'Signs with this key' : 'Signs in with this secret';
  // Only a renamed or file-delivered secret needs its own line; "X as X" says nothing.
  const renamed = cli?.secrets.some(
    (secret) => secret.injection === 'file' || secret.env !== secret.secretAlias,
  );
  return (
    <Card stacked attention={pending} pinned={actions !== undefined}>
      <View
        style={styles.heading}
        accessibilityRole={pending ? 'alert' : undefined}
        accessibilityLabel={
          pending
            ? `Approval required for ${title ?? (isHttp ? 'a web request' : 'a program')}`
            : undefined
        }
      >
        <View style={styles.title}>
          <Icon
            name={
              pending
                ? 'shield'
                : decision === 'denied' || decision === 'save_failed'
                  ? 'x-circle'
                  : 'check-circle'
            }
            color={
              pending || decision === 'denied' || decision === 'save_failed'
                ? theme.colors.attention
                : theme.colors.success
            }
          />
          <Text variant="bodySmall" style={styles.emphasis}>
            {title ?? (isHttp ? 'Web request' : 'Run a program')}
          </Text>
        </View>
        <View style={styles.status}>
          <StatusTag
            intent={
              pending || decision === 'denied' || decision === 'save_failed'
                ? 'needsSetup'
                : 'ready'
            }
            label={
              pending
                ? 'Approval required'
                : reopen?.status === 'expired'
                  ? 'Not used in time'
                  : labels[decision]
            }
          />
        </View>
        {onDismiss ? (
          <IconButton
            icon="x"
            accessibilityLabel="Hide request. It stays open in the chat."
            onPress={onDismiss}
          />
        ) : null}
      </View>
      <Body pinned={actions !== undefined}>
        {destination === undefined ? (
          <>
            {sourceLabel !== undefined ? (
              <Text variant="footnote" tone="muted" selectable>
                {spellOutBidiControls(sourceLabel)}
              </Text>
            ) : null}
            <PermissionRequestDetails input={request.input} inline={actions !== undefined} />
          </>
        ) : (
          // Stacked rather than side by side: a long alias or host wraps over the full
          // width instead of ending in "…" — the operator approves what they can read.
          <View style={styles.flow}>
            <View style={styles.flowNode}>
              <View style={styles.tile}>
                <Icon name="key" size={16} color={theme.colors.textMuted} />
              </View>
              <View style={styles.nodeText}>
                <Text variant="bodySmall" style={styles.emphasis} selectable>
                  {spellOutValue(aliases.join(', '))}
                </Text>
                {sourceLabel !== undefined ? (
                  <Text variant="footnote" tone="muted" selectable>
                    {spellOutValue(sourceLabel)}
                  </Text>
                ) : null}
              </View>
            </View>
            <View style={styles.connector}>
              <Icon name="arrow-down" size={14} color={theme.colors.textMuted} />
            </View>
            <View style={styles.flowNode}>
              <View style={styles.tile}>
                <Icon
                  name={isHttp ? 'globe' : 'terminal'}
                  size={16}
                  color={theme.colors.textMuted}
                />
              </View>
              <View style={styles.nodeText}>
                <Text
                  variant={isHttp ? 'bodySmall' : 'code'}
                  style={isHttp ? styles.emphasis : styles.compactCode}
                  selectable
                >
                  {isHttp ? spellOutValue(destination) : destination}
                </Text>
                {http ? (
                  <Text variant="footnote" tone="muted" selectable>
                    {transfer}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
        )}
        {destination !== undefined ? (
          <View style={styles.details}>
            {pending && http ? (
              <Text variant="subtitle" tone="default">
                {spellOutValue(
                  `Verity ${http.auth.kind === 'jwt' ? 'signs a request' : 'signs in'} to ${http.host} for the agent. The agent sees the answer, never the secret.`,
                )}
              </Text>
            ) : null}
            {pending && cli && renamed ? (
              <Text variant="subtitle" tone="default" selectable>
                {spellOutBidiControls(trustedCliInjectionSummary(cli))}
              </Text>
            ) : null}
            <Button
              label={expanded ? 'Hide technical details' : 'Show technical details'}
              variant="text"
              size="small"
              icon={expanded ? 'chevron-up' : 'chevron-down'}
              onPress={() => setExpanded(!expanded)}
            />
            {expanded ? (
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
                    <Text variant="code" style={styles.compactCode} selectable>
                      {trustedCliCommandLine(cli)}
                    </Text>
                    <Text variant="subtitle" tone="default" selectable>
                      {spellOutBidiControls(trustedCliInjectionSummary(cli))}
                    </Text>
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
        {pending && reported !== null ? <PlaceholderRows entries={reported} /> : null}
        {pending && cli && delivery === null && pendingDetails === undefined ? (
          <View style={styles.hint}>
            <Icon name="info" size={16} color={theme.colors.textMuted} />
            <Text variant="subtitle" tone="default" style={styles.noteText}>
              The program gets the secret itself, not just the result.
            </Text>
          </View>
        ) : null}
      </Body>
      {pending && pendingDetails !== undefined ? pendingDetails : null}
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
      {actions ? (
        <>
          <View style={styles.actions}>
            <Button
              label="Deny"
              variant="secondary"
              size="small"
              icon="x"
              disabled={actions.disabled}
              onPress={actions.deny}
            />
            {actions.allowUnavailable ? null : (
              <Button
                label={`${
                  plaintext
                    ? actions.signed && actions.allowLabel !== undefined
                      ? `${actions.allowLabel} plaintext`
                      : 'Allow plaintext once'
                    : remembering
                      ? 'Allow and remember'
                      : (actions.allowLabel ?? 'Allow once')
                }${actions.signed ? ' with Face ID' : ''}`}
                size="small"
                icon="check"
                disabled={
                  actions.disabled ||
                  unreadable ||
                  (plaintext && actions.allowPlaintext === undefined)
                }
                loading={actions.deciding}
                onPress={() =>
                  plaintext
                    ? actions.allowPlaintext?.()
                    : remembering && actions.allowAndRemember
                      ? actions.allowAndRemember()
                      : actions.allow()
                }
              />
            )}
          </View>
          {!actions.onceOnly && scopes.length > 0 ? (
            <View style={styles.actions}>
              {scopes.includes('session') ? (
                <Button
                  label="Allow this session"
                  variant="secondary"
                  size="small"
                  disabled={actions.disabled}
                  onPress={() => actions.allow('session')}
                />
              ) : null}
              {scopes.includes('project') ? (
                <Button
                  label="Allow in project for 30 days"
                  variant="secondary"
                  size="small"
                  disabled={actions.disabled}
                  onPress={() => actions.allow('project')}
                />
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
      {reopen ? (
        <View style={styles.reopen}>
          <Button
            label="Review again"
            accessibilityHint="Asks you to decide again. It does not run the action."
            variant="secondary"
            size="small"
            icon="rotate-ccw"
            loading={reopen.working}
            disabled={reopen.disabled}
            onPress={reopen.onPress}
          />
          {reopen.error ? <Text tone="attention">{reopen.error}</Text> : null}
        </View>
      ) : null}
    </Card>
  );
}

/** One row per placeholder with the hosts it is bound to. */
function PlaceholderRows({ entries }: { entries: readonly SecretDeliveryEntry[] }) {
  return entries.map((entry, index) =>
    entry.delivery === 'placeholder' ? (
      <Row
        key={`${index}:${entry.reference}`}
        leading={{ icon: 'shield' }}
        title={spellOutValue(`Placeholder → ${entry.destinations.join(', ')}`)}
        subtitle={spellOutValue(entry.reference)}
        wrap
      />
    ) : null,
  );
}

/** One warning for every secret the program receives in plaintext, with each reason. */
function PlaintextWarning({ entries }: { entries: readonly SecretDeliveryEntry[] }) {
  const plaintext = secretPlaintextEntries(entries);
  if (plaintext.length === 0) return null;
  const reasons = plaintext.map((entry) =>
    spellOutValue(`${entry.reference} · ${plaintextReasonSentence(entry.reason)}`),
  );
  return (
    <HintBox
      title="Plaintext access"
      message={`${reasons.join('\n')}\n\nThe program receives the actual secret value and can read, copy, and save it.`}
    />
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

function Body({ pinned, children }: { pinned: boolean; children: ReactNode }) {
  return pinned ? <PinnedScroll testID="secret-approval-body">{children}</PinnedScroll> : children;
}

const styles = StyleSheet.create((theme) => ({
  heading: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: theme.spacing.sm,
  },
  title: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  emphasis: { fontFamily: theme.fonts.semibold },
  compactCode: {
    fontSize: theme.typography.subtitle.fontSize,
    lineHeight: theme.typography.subtitle.lineHeight,
  },
  status: { marginLeft: 'auto' },
  flow: {
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  flowNode: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.md },
  // Neutral icon tile of the design system (§ 5.2 row anatomy): 32, radius 10, 6 % tint.
  tile: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: tint(theme.colors.text, 'neutral'),
  },
  // Centred under the tiles so the arrow reads as the link between both rows.
  connector: { width: 32, alignItems: 'center', paddingVertical: theme.spacing.xxs },
  // Wrapped text starts level with the tile's centre line on a single line.
  nodeText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing.xxs,
    paddingTop: theme.spacing.xs + theme.spacing.xxs,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  details: { alignItems: 'flex-start', gap: theme.spacing.sm },
  detailScroll: { alignSelf: 'stretch', maxHeight: 220 },
  detailInline: { alignSelf: 'stretch' },
  detailContent: { gap: theme.spacing.sm },
  reopen: { alignItems: 'flex-start', gap: theme.spacing.xs },
  hint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  noteText: { flexShrink: 1 },
}));
