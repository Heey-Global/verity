import {
  quoteDockerCommand,
  spellOutBidiControls,
  type DockerRequestSummary,
} from '@verity/mobile';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from './Icon';
import { Button, Card, IconButton, PinnedScroll, StatusTag, Text } from './ui';
import { tint } from './ui/tint';

function iconFor(summary: DockerRequestSummary): IconName {
  if (summary.operation === 'exec') return 'terminal';
  if (summary.operation === 'read_logs') return 'file-text';
  return 'server';
}

/**
 * Approval for one `verity_docker` call. Built like `SecretApprovalCard`: the target
 * container, then what happens to it, the exact command behind "technical details",
 * and a session-wide allowance offered only for read-only operations. The server decides
 * what an allowance covers; this card only chooses which buttons to show.
 */
export function DockerApprovalCard({
  summary,
  actions,
  onDismiss,
}: {
  summary: DockerRequestSummary;
  actions?: {
    disabled: boolean;
    deciding: boolean;
    allow: (scope?: 'session') => void;
    deny: () => void;
  };
  onDismiss?: (() => void) | undefined;
}) {
  const { theme } = useUnistyles();
  const [expanded, setExpanded] = useState(false);
  const { title, detail, commandLine, container, readOnly } = summary;
  const changes = !readOnly;
  const icon = iconFor(summary);
  return (
    <Card stacked attention pinned={actions !== undefined}>
      <View
        style={styles.heading}
        accessibilityRole="alert"
        accessibilityLabel={`Approval required for Docker: ${title}`}
      >
        <View style={styles.title}>
          <Icon name="shield" color={theme.colors.attention} />
          <Text variant="bodySmall" style={styles.emphasis}>
            Docker · {title}
          </Text>
        </View>
        <View style={styles.status}>
          <StatusTag intent="needsSetup" label="Approval required" />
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
        <View style={styles.flow}>
          {container !== undefined ? (
            <>
              <View style={styles.flowNode}>
                <View style={styles.tile}>
                  <Icon name="server" size={16} color={theme.colors.textMuted} />
                </View>
                <View style={styles.nodeText}>
                  <Text variant="bodySmall" style={styles.emphasis} selectable>
                    {spellOutBidiControls(container)}
                  </Text>
                  <Text variant="footnote" tone="muted">
                    Container
                  </Text>
                </View>
              </View>
              <View style={styles.connector}>
                <Icon name="arrow-down" size={14} color={theme.colors.textMuted} />
              </View>
            </>
          ) : null}
          <View style={styles.flowNode}>
            <View style={styles.tile}>
              <Icon name={icon} size={16} color={theme.colors.textMuted} />
            </View>
            <View style={styles.nodeText}>
              {summary.command !== undefined ? (
                <Text variant="code" style={styles.compactCode} selectable>
                  {spellOutBidiControls(quoteDockerCommand(summary.command))}
                </Text>
              ) : (
                <Text variant="bodySmall" style={styles.emphasis}>
                  {title}
                </Text>
              )}
              {detail !== undefined ? (
                <Text variant="footnote" tone="muted">
                  {spellOutBidiControls(detail)}
                </Text>
              ) : null}
            </View>
          </View>
        </View>
        <View style={styles.details}>
          <Text variant="subtitle" tone="default">
            {readOnly
              ? 'Verity runs this for the agent and returns the output. Recognised tokens and passwords in it are redacted.'
              : 'Verity runs this for the agent and returns the output.'}
          </Text>
          <Button
            label={expanded ? 'Hide technical details' : 'Show technical details'}
            variant="text"
            size="small"
            icon={expanded ? 'chevron-up' : 'chevron-down'}
            onPress={() => setExpanded(!expanded)}
          />
          {expanded ? (
            <View style={styles.detailContent}>
              <Text variant="code" style={styles.compactCode} selectable>
                {spellOutBidiControls(commandLine)}
              </Text>
            </View>
          ) : null}
        </View>
        {changes ? (
          <View style={styles.hint}>
            <Icon name="info" size={16} color={theme.colors.textMuted} />
            <Text variant="subtitle" tone="default" style={styles.noteText}>
              {summary.operation === 'exec'
                ? 'The command runs inside the container and can change files or processes. You approve this command only.'
                : 'This changes the container. You approve this action only.'}
            </Text>
          </View>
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
          {readOnly ? (
            <View style={styles.actions}>
              <Button
                label="Allow read-only Docker this session"
                variant="secondary"
                size="small"
                disabled={actions.disabled}
                onPress={() => actions.allow('session')}
              />
            </View>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

function Body({ pinned, children }: { pinned: boolean; children: ReactNode }) {
  return pinned ? <PinnedScroll testID="docker-approval-body">{children}</PinnedScroll> : children;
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
  tile: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: tint(theme.colors.text, 'neutral'),
  },
  connector: { width: 32, alignItems: 'center', paddingVertical: theme.spacing.xxs },
  nodeText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing.xxs,
    paddingTop: theme.spacing.xs + theme.spacing.xxs,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  details: { alignItems: 'flex-start', gap: theme.spacing.sm },
  detailContent: { alignSelf: 'stretch', gap: theme.spacing.sm },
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
