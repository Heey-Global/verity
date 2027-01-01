import type { AuditEvent } from '@verity/mobile';
import { useState } from 'react';

import { auditDate, logTime } from '../../lib/auditLabels';
import { portLabel } from '../../lib/networkEgressTarget';
import { firewallLeading, type FirewallVerdict } from '../network/firewallLeading';
import { Row, Sheet, StatusDot, Text } from '../ui';
import type { StatusIntent } from '../ui/Status';

const events = {
  'network.lookup_blocked': { action: 'Blocked DNS lookup for', verdict: 'blocked' },
  'network.requested': { action: 'Requested access to', verdict: 'requested' },
  'network.allowed': { action: 'Allowed', verdict: 'allowed' },
  'network.denied': { action: 'Denied', verdict: 'denied' },
  'network.revoked': { action: 'Removed access to', verdict: 'removed' },
  'network.expired': { action: 'Access expired for', verdict: 'expired' },
  'network.host_blocked': { action: 'Blocked', verdict: 'blocked' },
  'network.host_unblocked': { action: 'Unblocked', verdict: 'unblocked' },
} as const satisfies Record<string, { action: string; verdict: FirewallVerdict }>;

const VERDICTS: Record<FirewallVerdict, { label: string; intent: StatusIntent }> = {
  requested: { label: 'Requested', intent: 'action' },
  allowed: { label: 'Allowed', intent: 'ready' },
  allowed_for_now: { label: 'Allowed', intent: 'ready' },
  allowed_not_active: { label: 'Not open', intent: 'needsSetup' },
  denied: { label: 'Denied', intent: 'needsSetup' },
  blocked: { label: 'Blocked', intent: 'needsSetup' },
  removed: { label: 'Removed', intent: 'optional' },
  expired: { label: 'Expired', intent: 'optional' },
  unblocked: { label: 'Unblocked', intent: 'optional' },
};

export function NetworkEventRow({
  event,
  showProject = false,
  compact = false,
}: {
  event: AuditEvent;
  showProject?: boolean;
  /** A line of a short list inside a settings card: the host and its verdict. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const design = events[event.kind as keyof typeof events];
  const host = typeof event.payload.host === 'string' ? event.payload.host : null;
  const { port, protocol } = event.payload;
  const destinationPort =
    typeof port === 'number'
      ? protocol === 'tcp' || protocol === 'udp'
        ? portLabel({ port, protocol })
        : `Port ${port}`
      : null;
  const actor =
    event.initiator?.kind === 'user'
      ? event.initiator.isRequester
        ? 'You'
        : 'Project member'
      : null;
  const title = [design?.action ?? 'Network activity', host].filter(Boolean).join(' ');
  const project = event.project?.label ?? event.project?.id;
  return (
    <>
      {compact && design && host ? (
        <Row
          title={host}
          subtitle={[project, logTime(event.recordedAt)].filter(Boolean).join(' · ')}
          trailing={<StatusDot {...VERDICTS[design.verdict]} />}
          accessibilityLabel={title}
          onPress={() => setOpen(true)}
        />
      ) : (
        <Row
          title={title}
          subtitle={[
            destinationPort,
            showProject ? project : null,
            actor,
            logTime(event.recordedAt),
          ]
            .filter(Boolean)
            .join(' · ')}
          leading={firewallLeading(
            design?.verdict === 'allowed' && event.payload.duration === 'for_now'
              ? 'allowed_for_now'
              : design?.verdict,
          )}
          onPress={() => setOpen(true)}
          navigates
          wrap
        />
      )}
      {open ? (
        <Sheet visible title={title} onClose={() => setOpen(false)}>
          <Text variant="footnote">
            {auditDate(event.recordedAt)} · {logTime(event.recordedAt)}
          </Text>
          {host ? <Row title="Host" subtitle={host} /> : null}
          {destinationPort ? <Row title="Port" subtitle={destinationPort} /> : null}
          {project ? <Row title="Project" subtitle={project} /> : null}
          {actor ? <Row title="Decision by" subtitle={actor} /> : null}
          {event.kind === 'network.allowed' && event.payload.expiresAt === null ? (
            <Row
              title="Valid"
              subtitle={
                event.payload.duration === 'for_now'
                  ? 'Whole project, until its session ends'
                  : 'Until someone removes it'
              }
            />
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}
