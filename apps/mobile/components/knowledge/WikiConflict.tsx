import type { VerityClient, WikiConflict } from '@verity/mobile';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { proposalPassages } from '../../lib/wikiProposalDiff';
import { SettingsScaffold } from '../settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, Text } from '../ui';
import { pushKnowledge } from './knowledgeScope';
import { invalidateWikiCatalog, useWikiCatalog } from './useWikiCatalog';
import { catalogTitle, wikiDayInline } from './WikiViews';
import { ProposalPassage } from './WikiProposal';

/**
 * A Wiki page changed in a session while it changed in the Wiki. The page keeps
 * its current version until someone who may edit the Wiki chooses; either choice
 * clears the conflict and keeps the other version in the page's history.
 */
export function WikiConflictScreen({
  client,
  projectId,
  conflictId,
  readOnly = false,
}: {
  client: VerityClient;
  projectId: string;
  conflictId: string;
  readOnly?: boolean;
}) {
  const { catalog } = useWikiCatalog(client, projectId);
  const [conflict, setConflict] = useState<WikiConflict>();
  const [error, setError] = useState<string>();
  // Why a decision was refused stays on screen while the conflict is read again.
  const [decisionError, setDecisionError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A decision may finish after the user left; it must not move another screen.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setError(undefined);
    client.getWikiConflict(projectId, conflictId).then(
      (next) => {
        if (active) setConflict(next);
      },
      (failure: unknown) => {
        if (active)
          setError(failure instanceof Error ? failure.message : 'Could not load the conflict');
      },
    );
    return () => {
      active = false;
    };
  }, [client, projectId, conflictId, attempt]);

  const passages = useMemo(
    () =>
      conflict && !conflict.deletion && conflict.proposed !== null
        ? proposalPassages(conflict.current?.content ?? null, conflict.proposed)
        : [],
    [conflict],
  );

  const resolve = async (keep: 'current' | 'proposed') => {
    if (!conflict) return;
    setSaving(true);
    setDecisionError(undefined);
    try {
      await client.resolveWikiConflict(
        projectId,
        conflictId,
        keep,
        conflict.current?.version ?? null,
      );
      invalidateWikiCatalog(projectId);
      if (mounted.current) router.back();
    } catch (failure: unknown) {
      if (!mounted.current) return;
      setDecisionError(
        failure instanceof Error ? failure.message : 'Could not resolve the conflict',
      );
      // The page may have changed; show what it is now.
      setAttempt((value) => value + 1);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const title = conflict
    ? catalog
      ? catalogTitle(catalog, `insights/${conflict.path}`)
      : (conflict.path.split('/').at(-1) ?? conflict.path)
    : '';
  // Without the proposed text the app cannot keep both versions; Files can.
  const inFiles =
    conflict !== undefined &&
    (conflict.binary || (!conflict.deletion && conflict.proposed === null));
  const decidable = conflict !== undefined && !readOnly && !inFiles;
  const footer = inFiles ? (
    <Button
      label="Open in Files"
      variant="secondary"
      onPress={() =>
        pushKnowledge(
          { kind: 'project', projectId },
          { folder: `insights/Conflicts/${conflictId}` },
        )
      }
      fullWidth
    />
  ) : decidable ? (
    <View style={styles.footer}>
      <View style={styles.flex}>
        <Button
          label="Keep current"
          variant="secondary"
          disabled={saving}
          onPress={() => void resolve('current')}
          fullWidth
        />
      </View>
      <View style={styles.flex}>
        <Button
          label={conflict.deletion ? 'Delete page' : 'Use proposed'}
          disabled={saving}
          onPress={() => void resolve('proposed')}
          fullWidth
        />
      </View>
    </View>
  ) : undefined;

  return (
    <SettingsScaffold
      title="Edit conflict"
      detail
      state={{ error: decisionError ?? error, saving }}
      onRetry={() => {
        setDecisionError(undefined);
        setAttempt((value) => value + 1);
      }}
      {...(footer ? { footer } : {})}
    >
      {conflict === undefined ? (
        error ? null : (
          <ActivityIndicator />
        )
      ) : (
        <View style={styles.root} testID="wiki-conflict">
          <View style={styles.head}>
            <Text variant="title">{title}</Text>
            <Text variant="footnote" tone="muted">
              {`Changed in a session while the page changed in the Wiki · ${wikiDayInline(conflict.createdAt)}`}
            </Text>
          </View>

          <SectionHeader title="Differences" />
          <Group>
            {inFiles ? (
              <View style={styles.passage}>
                <Text variant="bodySmall" tone="muted">
                  {conflict.binary
                    ? 'This file is not text or too large to compare here. Compare both versions in Files.'
                    : 'The proposed version is missing here. Look at the conflict in Files.'}
                </Text>
              </View>
            ) : conflict.deletion ? (
              <View style={styles.passage}>
                <Text variant="bodySmall">The session deleted this page.</Text>
              </View>
            ) : passages.length ? (
              passages.map((passage, position) => (
                <ProposalPassage
                  key={position}
                  passage={passage}
                  labels={{ before: 'Current', after: 'Proposed' }}
                />
              ))
            ) : (
              <View style={styles.passage}>
                <Text variant="footnote" tone="muted">
                  Only spacing and line breaks differ
                </Text>
              </View>
            )}
          </Group>

          {conflict.sessionId ? (
            <>
              <SectionHeader title="Proposed in" />
              <Group>
                <Row
                  leading={{ icon: 'message-square' }}
                  title="Session"
                  subtitle={wikiDayInline(conflict.createdAt)}
                  navigates
                  onPress={() =>
                    router.push({
                      pathname: '/session/[id]',
                      params: { id: conflict.sessionId! },
                    })
                  }
                />
              </Group>
            </>
          ) : null}
          <Text variant="footnote" tone="muted">
            {readOnly
              ? 'Project managers decide which version the page keeps.'
              : "The page stays as it is until you choose. The other version remains in the page's history."}
          </Text>
        </View>
      )}
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.spacing.md },
  head: { gap: theme.spacing.xs },
  passage: { padding: theme.spacing.md, gap: theme.spacing.xs },
  footer: { flexDirection: 'row', gap: theme.spacing.sm },
  flex: { flex: 1 },
}));
