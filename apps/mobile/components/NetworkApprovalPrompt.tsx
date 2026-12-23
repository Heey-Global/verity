import { type ProjectEgressPolicy, type VerityClient, VerityApiError } from '@verity/mobile';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useConnectionRecovered, useHidesConnectionError } from '../hooks/useServerConnection';
import { portLabel } from '../lib/networkEgressTarget';
import { FIREWALL_ICON, firewallLeading } from './network/firewallLeading';
import {
  ApprovalCard,
  ApprovalFlow,
  ApprovalNote,
  Text,
  type AccessChoice,
  type AccessDecision,
  type ApprovalAction,
} from './ui';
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
  const [snapshot, setSnapshot] = useState<{
    projectId: string;
    policy: ProjectEgressPolicy;
  }>();
  const [selectedTarget, setSelectedTarget] = useState<string>();
  // A failed refresh keeps what failed: a server update or outage is the header
  // bar's to report, so the card does not repeat it beside the bar.
  const [error, setError] = useState<{ text: string; loadFailure?: unknown }>();
  const [working, setWorking] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<AccessChoice | 'always'>();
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
    setPendingChoice(undefined);
    busy.current = false;
    const load = async (): Promise<void> => {
      if (stopped || fetching || busy.current || AppState.currentState === 'background') return;
      fetching = true;
      const version = policyVersion.current;
      try {
        const policy = await client.getProjectEgress(projectId);
        if (!stopped && policyVersion.current === version) {
          setSnapshot({ projectId, policy });
          // A later successful refresh ends a refresh failure, not a failed decision.
          setError((current) => (current && 'loadFailure' in current ? undefined : current));
        }
      } catch (caught) {
        // A failed refresh must not leave stale approval buttons actionable.
        if (!stopped && policyVersion.current === version) {
          setSnapshot(undefined);
          if (!(caught instanceof VerityApiError && [403, 404].includes(caught.status)))
            setError({
              text: 'Could not refresh network requests. Try again.',
              loadFailure: caught,
            });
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

  const hidesLoadFailure = useHidesConnectionError(error?.loadFailure);
  useConnectionRecovered(() => {
    if (error?.loadFailure !== undefined) void refresh.current?.();
  });

  const policy = snapshot?.projectId === projectId ? snapshot.policy : undefined;
  const pending = Object.values(policy?.requests ?? {})
    .filter((request) => request.status === 'pending')
    .sort((a, b) => a.createdAt - b.createdAt);
  const targetKey = (target: ProjectEgressPolicy['requests'][string]['target']) =>
    // A host name never holds a newline, so the joined key is unambiguous.
    [target.host, target.protocol, String(target.port)].join('\n');
  const request = pending.find((entry) => targetKey(entry.target) === selectedTarget) ?? pending[0];
  usePermissionHaptic(true, request?.id);

  const decide = async (choice: AccessChoice | 'always' | 'review'): Promise<void> => {
    if (!request || !policy || busy.current) return;
    if (choice === 'session' && (!sessionId || !request.sandboxGeneration)) return;
    if (choice !== 'review') setPendingChoice(choice);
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
                ...(choice === 'session' && sessionId
                  ? { duration: 'for_now' as const, sessionId }
                  : { duration: choice === 'always' ? ('always' as const) : ('once' as const) }),
                ...(sessionId ? { resumeSessionId: sessionId } : {}),
              }),
        });
      }
      if (generation.current === current) setSnapshot(undefined);
    } catch (caught) {
      if (generation.current === current) {
        setSnapshot(undefined);
        setError({
          text:
            caught instanceof VerityApiError && caught.status === 403
              ? 'Managing network requests requires project management permission.'
              : caught instanceof VerityApiError && caught.status === 409
                ? 'Network rules changed. Review the refreshed request before deciding.'
                : 'Could not save your network decision. Try again.',
        });
      }
    } finally {
      if (generation.current === current) {
        busy.current = false;
        setWorking(false);
        setPendingChoice(undefined);
        await refresh.current?.();
      }
    }
  };

  if (!request && (!error || hidesLoadFailure)) return null;
  const expired = request?.expiresAt != null && request.expiresAt <= Date.now();
  const stale = request !== undefined && (request.revision !== policy?.revision || expired);
  const refreshAction: ApprovalAction = {
    label: 'Refresh network requests',
    icon: 'refresh-cw',
    onPress: () => void refresh.current?.(),
  };
  const reviewAction: ApprovalAction = {
    label: 'Review current request',
    variant: 'primary',
    disabled: working,
    onPress: () => void decide('review'),
  };
  const sessionBound = sessionId !== undefined && request?.sandboxGeneration !== undefined;
  // A server without "Allow once" rejects it; that card keeps the answers it understands.
  const legacy = policy?.allowOnce !== true;
  const legacyDecisions: ApprovalAction[] =
    request === undefined || stale || !legacy
      ? []
      : [
          { label: 'Deny', icon: 'x', disabled: working, onPress: () => void decide('deny') },
          ...(sessionBound
            ? [
                {
                  label: 'Allow for now',
                  accessibilityHint: 'Whole project, until this session ends',
                  disabled: working,
                  onPress: () => void decide('session'),
                },
              ]
            : []),
          {
            label: 'Always allow',
            variant: 'primary' as const,
            icon: 'check' as const,
            disabled: working,
            onPress: () => void decide('always'),
          },
        ];
  const access: AccessDecision | undefined =
    request === undefined || stale || legacy
      ? undefined
      : {
          disabled: working && pendingChoice === undefined,
          pending: pendingChoice,
          sessionDisabled: !sessionBound,
          sessionHint: 'Whole project, until this session ends',
          always: {
            hint: 'Permanent rule for this project until you remove it in network settings',
            onDecide: () => void decide('always'),
          },
          onDecide: (choice) => void decide(choice),
        };
  const actions = [
    ...(error ? [refreshAction] : []),
    ...(stale ? [reviewAction] : []),
    ...legacyDecisions,
  ];
  return (
    <ApprovalCard
      // A new request opens unfolded, never inheriting the last one's fold.
      key={request?.id ?? 'error'}
      pinned
      leading={firewallLeading(request ? 'requested' : undefined)}
      title={request ? `Allow network access to ${request.target.host}?` : 'Network access'}
      subtitle={request ? portLabel(request.target) : undefined}
      status={request ? undefined : { intent: 'unknown', label: 'Not loaded' }}
      alertLabel={request ? 'Network access needs your approval' : undefined}
      actions={actions}
      access={access}
      footer={
        <>
          {stale ? (
            <Text tone="attention">
              {expired
                ? 'This request expired. Review it again before approving it.'
                : 'Network rules changed. Review this request again before approving it.'}
            </Text>
          ) : null}
          {error ? <Text tone="attention">{error.text}</Text> : null}
        </>
      }
    >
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
            <ApprovalNote icon="rotate-cw">
              {legacy
                ? request.sandboxGeneration
                  ? 'The agent retries automatically after approval. “Allow for now” covers the whole project until this session ends.'
                  : 'The agent retries automatically after approval.'
                : request.sandboxGeneration
                  ? 'Allow once opens this host and port for five minutes. Allow for this session opens it for the whole project until this session ends. Always allow keeps it open until you remove the rule. The agent retries automatically.'
                  : 'Allow once opens this host and port for five minutes. Always allow keeps it open until you remove the rule. The agent retries automatically.'}
            </ApprovalNote>
          ) : null}
          {pending.length > 1 ? (
            <Text variant="subtitle">{`${pending.length} network requests awaiting a decision`}</Text>
          ) : null}
        </>
      ) : undefined}
    </ApprovalCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  emphasis: { fontFamily: theme.fonts.semibold },
}));
