import {
  quoteDockerCommand,
  spellOutBidiControls,
  type DockerRequestSummary,
} from '@verity/mobile';
import { useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { approvalLeading } from './approval/approvalLeading';
import type { IconName } from './Icon';
import { ApprovalCard, ApprovalFlow, ApprovalNote, Button, Text } from './ui';

function iconFor(summary: DockerRequestSummary): IconName {
  if (summary.operation === 'exec') return 'terminal';
  if (summary.operation === 'read_logs') return 'file-text';
  return 'server';
}

/**
 * Approval for one `verity_docker` call on the shared approval card: the target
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
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(true);
  const { title, detail, commandLine, container, readOnly } = summary;
  const pinned = actions !== undefined;
  return (
    <ApprovalCard
      leading={approvalLeading('verity_docker')}
      title={`Docker: ${title}?`}
      expanded={open}
      onExpandedChange={setOpen}
      subtitle={
        container !== undefined
          ? open
            ? undefined
            : spellOutBidiControls(`Container ${container}`)
          : readOnly
            ? 'Read only'
            : 'Changes Docker'
      }
      pinned={pinned}
      bodyTestID={pinned ? 'docker-approval-body' : undefined}
      alertLabel={`Approval required for Docker: ${title}`}
      onDismiss={onDismiss}
      actions={
        actions
          ? [
              {
                label: 'Deny',
                icon: 'x',
                disabled: actions.disabled,
                onPress: actions.deny,
              },
              {
                label: 'Allow once',
                variant: 'primary',
                icon: 'check',
                disabled: actions.disabled,
                loading: actions.deciding,
                onPress: () => actions.allow(),
              },
            ]
          : []
      }
      moreActions={
        actions && readOnly
          ? [
              {
                label: 'Allow read-only Docker this session',
                disabled: actions.disabled,
                onPress: () => actions.allow('session'),
              },
            ]
          : []
      }
    >
      <ApprovalFlow
        {...(container !== undefined
          ? {
              from: {
                icon: 'server' as const,
                title: (
                  <Text variant="bodySmall" style={styles.emphasis} selectable>
                    {spellOutBidiControls(container)}
                  </Text>
                ),
                detail: (
                  <Text variant="footnote" tone="muted">
                    Container
                  </Text>
                ),
              },
            }
          : {
              from: {
                icon: 'box' as const,
                title: (
                  <Text variant="bodySmall" style={styles.emphasis}>
                    Docker on the Verity host
                  </Text>
                ),
              },
            })}
        to={{
          icon: iconFor(summary),
          title:
            summary.command !== undefined ? (
              <Text variant="code" style={styles.compactCode} selectable>
                {spellOutBidiControls(quoteDockerCommand(summary.command))}
              </Text>
            ) : (
              <Text variant="bodySmall" style={styles.emphasis}>
                {title}
              </Text>
            ),
          detail:
            detail !== undefined ? (
              <Text variant="footnote" tone="muted">
                {spellOutBidiControls(detail)}
              </Text>
            ) : undefined,
        }}
      />
      <Text variant="subtitle" tone="default">
        {readOnly
          ? 'Verity runs this for the agent and returns the output. Recognised tokens and passwords in it are redacted.'
          : 'Verity runs this for the agent and returns the output.'}
      </Text>
      {readOnly ? null : (
        <ApprovalNote>
          {summary.operation === 'exec'
            ? 'The command runs inside the container and can change files or processes. You approve this command only.'
            : 'This changes the container. You approve this action only.'}
        </ApprovalNote>
      )}
      <View style={styles.details}>
        <Button
          label={expanded ? 'Hide technical details' : 'Show technical details'}
          variant="text"
          size="small"
          icon={expanded ? 'chevron-up' : 'chevron-down'}
          onPress={() => setExpanded(!expanded)}
        />
        {expanded ? (
          <Text variant="code" style={styles.compactCode} selectable>
            {spellOutBidiControls(commandLine)}
          </Text>
        ) : null}
      </View>
    </ApprovalCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  emphasis: { fontFamily: theme.fonts.semibold },
  compactCode: {
    fontSize: theme.typography.subtitle.fontSize,
    lineHeight: theme.typography.subtitle.lineHeight,
  },
  details: { alignItems: 'flex-start', alignSelf: 'stretch', gap: theme.spacing.sm },
}));
