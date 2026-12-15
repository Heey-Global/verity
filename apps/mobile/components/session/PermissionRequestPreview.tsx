import {
  diagnosticsApprovalSummary,
  NETWORK_SHARE_DELETE_WARNING,
  NETWORK_SHARE_FOLDER_DELETE_WARNING,
  networkShareDeleteScope,
  networkShareApprovalEffect,
  networkShareApprovalSummary,
  networkShareItemName,
  networkSharePlace,
  spellOutBidiControls,
} from '@verity/mobile';
import { useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ApprovalFlow, ApprovalNote, Button, Card, Text } from '../ui';
import { PermissionRequestDetails, ReadableFieldList } from './PermissionRequestDetails';

/** What approving leaves alone; the flow above already says what is read. */
const DIAGNOSTICS_APPROVAL_NOTE =
  'Nothing is changed. Passwords, secrets and chat contents are not included.';

/**
 * The body of an approval card for a tool without a summary of its own: a
 * network share change or a diagnostics read in words, or else the full request.
 */
export function PermissionRequestPreview({ tool, input }: { tool: string; input: unknown }) {
  const share = tool === 'verity_network_shares' ? networkShareApprovalSummary(input) : null;
  const diagnostics = tool === 'verity_diagnostics' ? diagnosticsApprovalSummary(input) : null;
  const [full, setFull] = useState(false);
  const fullRequest = (
    <View style={styles.details}>
      <Button
        label={full ? 'Hide all details' : 'Show all details'}
        variant="text"
        size="small"
        icon={full ? 'chevron-up' : 'chevron-down'}
        onPress={() => setFull(!full)}
      />
      {full ? <PermissionRequestDetails input={input} inline /> : null}
    </View>
  );
  if (diagnostics !== null)
    return (
      <View style={styles.diagnostics} testID="diagnostics-approval">
        <ApprovalFlow
          from={{
            icon: 'server',
            title: <Text variant="bodySmall">Verity server</Text>,
            detail: (
              <Text variant="footnote" tone="muted">
                Version, readiness, memory and disk, recent errors
              </Text>
            ),
          }}
          to={{
            icon: 'message-square',
            title: <Text variant="bodySmall">This session’s agent</Text>,
            detail: (
              <Text variant="footnote" tone="muted">
                Reads the snapshot once
              </Text>
            ),
          }}
        />
        <ReadableFieldList
          fields={[
            {
              label: 'Period',
              value: { kind: 'text', text: `${diagnostics.period} (your time)`, code: false },
            },
            ...diagnostics.scope.map((line, index) => ({
              label: index === 0 ? 'Includes' : '',
              value: { kind: 'text' as const, text: spellOutBidiControls(line), code: false },
            })),
          ]}
        />
        <ApprovalNote>{DIAGNOSTICS_APPROVAL_NOTE}</ApprovalNote>
        {fullRequest}
      </View>
    );
  if (share === null) return <PermissionRequestDetails input={input} inline />;
  const scope = networkShareDeleteScope(share);
  const destinationLabel = share.action === 'rename' ? 'New name' : 'To';
  return (
    <View style={styles.content} testID="network-share-approval">
      <Text variant="label">{share.destination === null ? capitalized(share.kind) : 'From'}</Text>
      <Text selectable>{spellOutBidiControls(networkSharePlace(share.location))}</Text>
      {share.destination === null ? null : (
        <>
          <Text variant="label">{destinationLabel}</Text>
          <Text selectable>
            {spellOutBidiControls(
              share.action === 'rename'
                ? networkShareItemName(share.destination)
                : networkSharePlace(share.destination),
            )}
          </Text>
        </>
      )}
      {scope !== undefined ? <Text variant="row">{scope}</Text> : null}
      <Text variant="subtitle" tone="muted">
        {networkShareApprovalEffect(share)}
      </Text>
      {share.action === 'delete' ? (
        <Text variant="subtitle" tone="attention">
          {share.kind === 'file'
            ? NETWORK_SHARE_DELETE_WARNING
            : NETWORK_SHARE_FOLDER_DELETE_WARNING}
        </Text>
      ) : null}
      {share.content?.preview != null ? (
        <>
          <Text variant="label">New content</Text>
          <Card>
            <Text variant="code" selectable numberOfLines={full ? undefined : 6}>
              {spellOutBidiControls(share.content.preview)}
            </Text>
          </Card>
        </>
      ) : null}
      {fullRequest}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { flexDirection: 'column', gap: theme.spacing.xs },
  diagnostics: { gap: theme.spacing.md },
  details: { alignItems: 'flex-start', alignSelf: 'stretch', gap: theme.spacing.sm },
}));

const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
