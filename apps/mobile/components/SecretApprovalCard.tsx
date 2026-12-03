import type { AgentEvent } from '@verity/events';
import {
  brokeredAuthSentence,
  brokeredHttpSummary,
  secretGrantScopes,
  spellOutBidiControls,
  trustedCliCommandLine,
  trustedCliInjectionSummary,
  trustedCliSummary,
  type PendingPermission,
  type StandingSecretGrantScope,
} from '@verity/mobile';
import { useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from './Icon';
import { PermissionRequestDetails } from './session/PermissionRequestDetails';
import type { ReopenableStatus } from '../hooks/useReopenableSecretApprovals';
import { Button, Card, IconButton, PinnedScroll, StatusTag, Text } from './ui';
import { tint } from './ui/tint';

type Request = Pick<PendingPermission, 'tool' | 'input' | 'secretSource'>;

/** A call reading several Doppler bindings arrives as a list without a config. */
function dopplerSourceLabel(source: { project: string; config: string }): string {
  return source.config === ''
    ? `Doppler · ${source.project}`
    : `Doppler · ${source.project} / ${source.config}`;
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
}: {
  request: Request;
  decision?: Decision;
  actions?: {
    disabled: boolean;
    deciding: boolean;
    allow: (scope?: StandingSecretGrantScope) => void;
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
  const scopes = secretGrantScopes(request.tool);
  const aliases = http
    ? [http.secretAlias]
    : (cli?.secrets.map((secret) => secret.secretAlias) ?? []);
  const source = request.secretSource;
  const destination = http?.host ?? cli?.executable.split('/').pop();
  const detailsLabel = isHttp ? 'View request' : 'View command';
  const transfer = http?.auth.kind === 'jwt' ? 'Signed JWT' : 'For authentication';
  return (
    <Card stacked attention={pending} pinned={actions !== undefined}>
      <View
        style={styles.heading}
        accessibilityRole={pending ? 'alert' : undefined}
        accessibilityLabel={
          pending ? `Approval required for ${isHttp ? 'an HTTP request' : 'a command'}` : undefined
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
            {isHttp ? 'HTTP request' : 'Command'}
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
            {source ? (
              <Text variant="footnote" tone="muted" selectable>
                {spellOutBidiControls(dopplerSourceLabel(source))}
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
                <Text variant="footnote" tone="muted" selectable>
                  {source && !pending ? spellOutValue(dopplerSourceLabel(source)) : 'Doppler'}
                </Text>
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
                  {spellOutValue(destination)}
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
            {pending ? null : (
              <Button
                label={expanded ? 'Hide details' : detailsLabel}
                variant="text"
                size="small"
                icon={expanded ? 'chevron-up' : 'chevron-down'}
                onPress={() => setExpanded(!expanded)}
              />
            )}
            {expanded || pending ? (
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
                {source ? (
                  <Text variant="footnote" tone="muted" selectable>
                    {spellOutBidiControls(dopplerSourceLabel(source))}
                  </Text>
                ) : null}
              </DetailsBox>
            ) : null}
          </View>
        ) : null}
        {pending && cli ? (
          <Text variant="subtitle" tone="muted">
            The command can read and share the full secret.
          </Text>
        ) : null}
      </Body>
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
            <Button
              label="Allow once"
              size="small"
              icon="check"
              disabled={actions.disabled}
              loading={actions.deciding}
              onPress={() => actions.allow()}
            />
          </View>
          {scopes.length > 0 ? (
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
      {pending && !cli ? (
        <View style={styles.note}>
          <Icon name="shield" size={14} color={theme.colors.textMuted} />
          <Text variant="footnote" tone="muted" style={styles.noteText}>
            Verity does not pass the secret value to the agent.
          </Text>
        </View>
      ) : null}
    </Card>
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
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.xs },
  noteText: { flexShrink: 1 },
}));
