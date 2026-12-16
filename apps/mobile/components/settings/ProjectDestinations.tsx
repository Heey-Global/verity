import { type ProjectEgressPolicy, type VerityClient, VerityApiError } from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { portLabel } from '../../lib/networkEgressTarget';
import { ApprovalCard, Button, Row, StatusDot, Text, useConfirm } from '../ui';
import { firewallLeading } from '../network/firewallLeading';
import { ProjectNetworkActivity } from './ProjectNetworkActivity';
import { SettingsGroup, SettingsListPanel } from './SettingsChrome';

/** Destination rules are project settings; saving one never activates the host fence.
 *  Deciding, reopening and revoking need manage; anyone else sees the rules only. */
export function ProjectDestinations({
  client,
  projectId,
  canDecide = true,
  showActivity = false,
  canReadGlobalLogs = false,
}: {
  client: VerityClient;
  projectId: string;
  canDecide?: boolean;
  showActivity?: boolean;
  canReadGlobalLogs?: boolean;
}) {
  const [confirm, confirmation] = useConfirm();
  const [policy, setPolicy] = useState<ProjectEgressPolicy>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [now, setNow] = useState(Date.now);
  const generation = useRef(0);
  const busy = useRef<false | symbol>(false);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const next = await client.getProjectEgress(projectId, showActivity);
      if (generation.current !== current) return;
      setPolicy(next);
      setNow(Date.now());
    } catch (caught) {
      if (generation.current !== current) return;
      setPolicy(undefined);
      setError(
        caught instanceof VerityApiError && caught.status === 403
          ? 'You do not have permission to view destination rules.'
          : caught instanceof VerityApiError && caught.status === 404
            ? 'Update your server to manage destination rules.'
            : 'Could not load destination rules. Try again.',
      );
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [client, projectId, showActivity]);

  useEffect(() => {
    setPolicy(undefined);
    setError(undefined);
    setForbidden(false);
    busy.current = false;
    setWorking(false);
    void load();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      generation.current += 1;
      clearInterval(timer);
    };
  }, [load]);

  // Requests arrive while the screen is in the background. Re-read on return, skipping
  // the first focus (the mount already loads) and never racing a decision in flight.
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!focused.current) {
        focused.current = true;
        return;
      }
      if (!busy.current) void latestLoad.current();
    }, []),
  );

  const change = async (operation: () => Promise<void>) => {
    if (busy.current || loading || forbidden) return;
    const operationId = Symbol();
    busy.current = operationId;
    setWorking(true);
    setError(undefined);
    const current = generation.current;
    try {
      await operation();
      if (generation.current !== current) return;
      await load();
    } catch (caught) {
      if (generation.current !== current) return;
      if (caught instanceof VerityApiError && caught.status === 403) {
        setForbidden(true);
        setError('Managing destination rules requires project management permission.');
      } else if (caught instanceof VerityApiError && caught.status === 409) {
        setError(
          'Destination rules changed or the request expired. Review the refreshed list before deciding again.',
        );
      } else {
        setError(
          'Could not save destination rules. Review the refreshed list before trying again.',
        );
      }
      // A dropped response can hide a successful write. Re-read without replaying it.
      await load();
    } finally {
      if (busy.current === operationId) {
        busy.current = false;
        setWorking(false);
      }
    }
  };

  const pending = Object.values(policy?.requests ?? {}).filter(
    (request) =>
      request.status === 'pending' &&
      (request.expiresAt === null || request.expiresAt > now) &&
      request.revision === policy?.revision,
  );
  const grants = (policy?.grants ?? []).filter(
    (grant) =>
      grant.revokedAt === undefined &&
      (grant.lifetime !== undefined || grant.expiresAt === null || grant.expiresAt > now),
  );
  const grantsByHost = new Map<string, typeof grants>();
  for (const grant of grants) {
    const group = grantsByHost.get(grant.target.host);
    if (group) group.push(grant);
    else grantsByHost.set(grant.target.host, [grant]);
  }
  const previous = Object.values(policy?.requests ?? {}).filter(
    (request) =>
      !policy?.blockedHosts?.[request.target.host] &&
      !pending.includes(request) &&
      !grants.some(
        (grant) =>
          grant.target.host === request.target.host &&
          grant.target.protocol === request.target.protocol &&
          grant.target.port === request.target.port,
      ),
  );
  const disabled = loading || working || forbidden;
  const setHostBlocked = (host: string, blocked: boolean) => {
    if (!policy || !canDecide) return;
    const apply = () =>
      change(() =>
        client.setProjectEgressHostBlocked(projectId, {
          host,
          blocked,
          revision: policy.revision,
        }),
      );
    if (!blocked) return void apply();
    confirm({
      title: `Block ${host}?`,
      message:
        'This removes all current port approvals for this host and blocks new direct connections.',
      confirmLabel: 'Block',
      destructive: true,
      onConfirm: apply,
    });
  };
  const retry = () => {
    setError(undefined);
    setForbidden(false);
    void load();
  };
  const blocked = Object.keys(policy?.blockedHosts ?? {}).sort();
  return (
    <>
      {policy?.protection || policy?.sandboxProtection ? (
        <SettingsGroup title="Protection">
          <SettingsListPanel>
            {policy.protection ? (
              <Row
                title="Server protection"
                subtitle="Applies to the next sandbox generation"
                leading={{ icon: 'server' }}
                trailing={
                  <StatusDot
                    intent={
                      policy.protection === 'on'
                        ? 'ready'
                        : policy.protection === 'off'
                          ? 'optional'
                          : 'needsSetup'
                    }
                    label={{ on: 'On', off: 'Off', unavailable: 'Unavailable' }[policy.protection]}
                  />
                }
              />
            ) : null}
            {policy.sandboxProtection ? (
              <Row
                title="Running sandbox"
                leading={{ icon: 'box' }}
                trailing={
                  <StatusDot
                    intent={policy.sandboxProtection === 'protected' ? 'ready' : 'optional'}
                    label={
                      {
                        protected: 'Protected',
                        open: 'Open network',
                        stopped: 'Stopped',
                        unknown: 'Unknown',
                      }[policy.sandboxProtection]
                    }
                  />
                }
              />
            ) : null}
          </SettingsListPanel>
          <Text variant="subtitle" tone="muted">
            Sessions in this project reach only the hosts and ports allowed here.
          </Text>
        </SettingsGroup>
      ) : null}
      {error ? (
        <>
          <Text tone="attention" accessibilityRole="alert">
            {error}
          </Text>
          <Button
            label="Try again"
            variant="secondary"
            size="compact"
            disabled={loading || working}
            onPress={retry}
          />
        </>
      ) : null}
      {!policy && loading ? <Text tone="muted">Loading network rules…</Text> : null}
      {policy && pending.length ? (
        <SettingsGroup title="Waiting for you">
          <View style={styles.requests}>
            {pending.map((request) => {
              const port = portLabel(request.target);
              const target = `${request.target.host} · ${port}`;
              const decide = (allow: boolean) =>
                void change(() =>
                  client.decideProjectEgress(projectId, {
                    requestId: request.id,
                    revision: policy.revision,
                    ...(allow ? { allow: true, duration: 'always' } : { allow: false }),
                  }),
                );
              return (
                <ApprovalCard
                  key={request.id}
                  title="Network"
                  leading={firewallLeading('requested')}
                  status={
                    canDecide
                      ? { intent: 'needsSetup', label: 'Review' }
                      : { intent: 'action', label: 'Pending' }
                  }
                  attention={canDecide}
                  actions={
                    canDecide
                      ? [
                          {
                            label: 'Deny',
                            icon: 'x',
                            accessibilityLabel: `Deny ${target}`,
                            disabled,
                            onPress: () => decide(false),
                          },
                          {
                            label: 'Always allow',
                            icon: 'check',
                            variant: 'primary',
                            accessibilityLabel: `Always allow ${target}`,
                            disabled,
                            onPress: () => decide(true),
                          },
                        ]
                      : []
                  }
                >
                  <View>
                    <Text variant="row" selectable>
                      {request.target.host}
                    </Text>
                    <Text variant="subtitle">{port}</Text>
                  </View>
                  <Text variant="subtitle" tone="muted">
                    {request.expiresAt !== null
                      ? `Request expires ${new Date(request.expiresAt).toLocaleString()}`
                      : !canDecide
                        ? 'Waiting for a project manager'
                        : request.sandboxGeneration
                          ? 'To allow it only for now, answer in the session.'
                          : 'Waiting for your decision'}
                  </Text>
                </ApprovalCard>
              );
            })}
          </View>
        </SettingsGroup>
      ) : null}
      {policy && grants.length === 0 && pending.length === 0 && !previous.length ? (
        <SettingsListPanel>
          <Row
            title="No hosts allowed yet"
            subtitle="Requests from sessions appear here"
            leading={firewallLeading()}
          />
        </SettingsListPanel>
      ) : null}
      {Array.from(grantsByHost, ([host, entries]) => (
        <SettingsGroup
          key={host}
          title={host}
          trailing={
            canDecide ? (
              <Button
                label="Block"
                accessibilityLabel={`Block ${host}`}
                variant="destructive"
                size="compact"
                disabled={disabled}
                onPress={() => setHostBlocked(host, true)}
              />
            ) : null
          }
        >
          <SettingsListPanel>
            {entries.map((grant) => (
              <Row
                key={grant.id}
                title={portLabel(grant.target)}
                leading={firewallLeading(grant.lifetime ? 'allowed_for_now' : 'allowed')}
                subtitle={
                  grant.lifetime
                    ? 'Whole project, until its session ends'
                    : grant.expiresAt === null
                      ? 'Always allowed'
                      : `Expires ${new Date(grant.expiresAt).toLocaleString()}`
                }
                trailing={
                  canDecide && policy ? (
                    <Button
                      label="Remove"
                      accessibilityLabel={`Revoke ${host} · ${portLabel(grant.target)}`}
                      variant="secondary"
                      size="compact"
                      disabled={disabled}
                      onPress={() =>
                        void change(() =>
                          client.revokeProjectEgress(projectId, {
                            grantId: grant.id,
                            revision: policy.revision,
                          }),
                        )
                      }
                    />
                  ) : null
                }
              />
            ))}
          </SettingsListPanel>
        </SettingsGroup>
      ))}
      {policy && previous.length ? (
        <SettingsGroup
          title={
            previous.every((request) => request.status === 'denied') ? 'Denied' : 'Needs review'
          }
        >
          <SettingsListPanel>
            {previous.map((request) => {
              const target = `${request.target.host} · ${portLabel(request.target)}`;
              return (
                <Row
                  key={request.id}
                  title={request.target.host}
                  subtitle={
                    request.status === 'denied'
                      ? portLabel(request.target)
                      : `${portLabel(request.target)} · Needs a new request`
                  }
                  leading={firewallLeading(request.status === 'denied' ? 'denied' : 'expired')}
                  trailing={
                    canDecide ? (
                      <Button
                        label="Ask again"
                        accessibilityLabel={`Request approval again for ${target}`}
                        variant="secondary"
                        size="compact"
                        disabled={disabled}
                        onPress={() =>
                          void change(() =>
                            client.reopenProjectEgress(projectId, {
                              target: request.target,
                              revision: policy.revision,
                            }),
                          )
                        }
                      />
                    ) : null
                  }
                />
              );
            })}
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      {blocked.length ? (
        <SettingsGroup title="Blocked hosts">
          <SettingsListPanel>
            {blocked.map((host) => (
              <Row
                key={host}
                title={host}
                subtitle="All ports"
                leading={firewallLeading('blocked')}
                trailing={
                  canDecide ? (
                    <Button
                      label="Unblock"
                      accessibilityLabel={`Unblock ${host}`}
                      variant="secondary"
                      size="compact"
                      disabled={disabled}
                      onPress={() => setHostBlocked(host, false)}
                    />
                  ) : null
                }
              />
            ))}
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      {showActivity ? (
        <ProjectNetworkActivity
          client={client}
          projectId={projectId}
          revision={policy?.revision}
          canReadGlobalLogs={canReadGlobalLogs}
        />
      ) : null}
      {confirmation}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  requests: { gap: theme.spacing.md },
}));
