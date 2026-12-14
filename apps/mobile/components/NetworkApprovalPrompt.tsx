import { type ProjectEgressPolicy, type VerityClient, VerityApiError } from '@verity/mobile';
import { useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { portLabel } from '../lib/networkEgressTarget';
import { Icon } from './Icon';
import { FIREWALL_ICON } from './network/firewallLeading';
import { ApprovalFlow, Button, Card, StatusTag, Text } from './ui';
import { usePermissionHaptic } from './usePermissionHaptic';

/** DNS is attributed to the project, so these cards deliberately describe project scope. */
export function NetworkApprovalPrompt({
  client,
  projectId,
  sessionId,
}: {
  client: VerityClient;
  projectId: string;
  sessionId?: string;
}) {
  const { theme } = useUnistyles();
  const [snapshot, setSnapshot] = useState<{
    projectId: string;
    policy: ProjectEgressPolicy;
  }>();
  const [selectedTarget, setSelectedTarget] = useState<string>();
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState(false);
  const refresh = useRef<(() => Promise<void>) | undefined>(undefined);
  const busy = useRef(false);
  const generation = useRef(0);
  const policyVersion = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    let stopped = false;
    let fetching = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setSnapshot(undefined);
    setSelectedTarget(undefined);
    setError(undefined);
    setWorking(false);
    busy.current = false;
    const load = async (): Promise<void> => {
      if (stopped || fetching || busy.current || AppState.currentState === 'background') return;
      fetching = true;
      const version = policyVersion.current;
      try {
        const policy = await client.getProjectEgress(projectId);
        if (!stopped && policyVersion.current === version) setSnapshot({ projectId, policy });
      } catch (caught) {
        // A failed refresh must not leave stale approval buttons actionable.
        if (!stopped && policyVersion.current === version) {
          setSnapshot(undefined);
          if (!(caught instanceof VerityApiError && [403, 404].includes(caught.status)))
            setError('Could not refresh network requests. Try again.');
        }
      } finally {
        fetching = false;
      }
    };
    refresh.current = load;
    const poll = async (): Promise<void> => {
      await load();
      if (!stopped) timer = setTimeout(() => void poll(), 5000);
    };
    void poll();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
    });
    return () => {
      stopped = true;
      if (generation.current === current) refresh.current = undefined;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [client, projectId, sessionId]);

  const policy = snapshot?.projectId === projectId ? snapshot.policy : undefined;
  const pending = Object.values(policy?.requests ?? {})
    .filter((request) => request.status === 'pending')
    .sort((a, b) => a.createdAt - b.createdAt);
  const targetKey = (target: ProjectEgressPolicy['requests'][string]['target']) =>
    JSON.stringify([target.host, target.protocol, target.port]);
  const request = pending.find((entry) => targetKey(entry.target) === selectedTarget) ?? pending[0];
  usePermissionHaptic(true, request?.id);

  const decide = async (choice: 'always' | 'for_now' | 'deny' | 'review'): Promise<void> => {
    if (!request || !policy || busy.current) return;
    if (choice === 'for_now' && (!sessionId || !request.sandboxGeneration)) return;
    const current = generation.current;
    busy.current = true;
    policyVersion.current++;
    setWorking(true);
    setError(undefined);
    try {
      if (choice === 'review') {
        setSelectedTarget(targetKey(request.target));
        await client.reopenProjectEgress(projectId, {
          target: request.target,
          revision: policy.revision,
        });
      } else {
        await client.decideProjectEgress(projectId, {
          requestId: request.id,
          revision: policy.revision,
          ...(choice === 'deny'
            ? { allow: false }
            : {
                allow: true,
                duration: choice,
                ...(choice === 'for_now' && sessionId ? { sessionId } : {}),
                ...(sessionId ? { resumeSessionId: sessionId } : {}),
              }),
        });
      }
      if (generation.current === current) setSnapshot(undefined);
    } catch (caught) {
      if (generation.current === current) {
        setSnapshot(undefined);
        setError(
          caught instanceof VerityApiError && caught.status === 403
            ? 'Managing network requests requires project management permission.'
            : caught instanceof VerityApiError && caught.status === 409
              ? 'Network rules changed. Review the refreshed request before deciding.'
              : 'Could not save your network decision. Try again.',
        );
      }
    } finally {
      if (generation.current === current) {
        busy.current = false;
        setWorking(false);
        await refresh.current?.();
      }
    }
  };

  if (!request && !error) return null;
  const expired = request?.expiresAt != null && request.expiresAt <= Date.now();
  const stale = request !== undefined && (request.revision !== policy?.revision || expired);
  return (
    <Card attention stacked>
      <View
        style={styles.heading}
        accessibilityRole={request ? 'alert' : undefined}
        accessibilityLabel={request ? 'Network access needs your approval' : undefined}
      >
        <View style={styles.title}>
          <Icon name={FIREWALL_ICON} color={theme.colors.attention} />
          <Text variant="bodySmall" style={styles.emphasis}>
            Network access
          </Text>
        </View>
        {request ? (
          <View style={styles.status}>
            <StatusTag intent="needsSetup" label="Approval required" />
          </View>
        ) : null}
      </View>
      {request ? (
        <>
          <ApprovalFlow
            from={{
              icon: 'box',
              title: (
                <Text variant="bodySmall" style={styles.emphasis}>
                  This project’s sandbox
                </Text>
              ),
              detail: (
                <Text variant="footnote" tone="muted">
                  Every session and background process
                </Text>
              ),
            }}
            to={{
              icon: FIREWALL_ICON,
              title: (
                <Text variant="bodySmall" style={styles.emphasis} selectable>
                  {request.target.host}
                </Text>
              ),
              detail: (
                <Text variant="footnote" tone="muted">
                  {portLabel(request.target)}
                </Text>
              ),
            }}
          />
          {sessionId ? (
            <Text variant="subtitle" tone="default">
              The agent retries automatically after approval.
            </Text>
          ) : null}
          {pending.length > 1 ? (
            <Text>{`${pending.length} network requests awaiting a decision`}</Text>
          ) : null}
          {stale ? (
            <>
              <Text tone="attention">
                {expired
                  ? 'This request expired. Review it again before approving it.'
                  : 'Network rules changed. Review this request again before approving it.'}
              </Text>
              <Button
                label="Review current request"
                variant="secondary"
                disabled={working}
                onPress={() => void decide('review')}
              />
            </>
          ) : (
            <>
              <Button
                label="Always allow"
                disabled={working}
                onPress={() => void decide('always')}
              />
              {sessionId && request.sandboxGeneration ? (
                <Button
                  variant="secondary"
                  label="Allow for now"
                  accessibilityHint="Until this session ends or the sandbox restarts"
                  disabled={working}
                  onPress={() => void decide('for_now')}
                />
              ) : null}
              <Button
                label="Deny"
                variant="secondary"
                disabled={working}
                onPress={() => void decide('deny')}
              />
            </>
          )}
        </>
      ) : null}
      {error ? <Text tone="attention">{error}</Text> : null}
      {error ? (
        <Button
          label="Refresh network requests"
          variant="secondary"
          onPress={() => void refresh.current?.()}
        />
      ) : null}
    </Card>
  );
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
  status: { marginLeft: 'auto' },
}));
