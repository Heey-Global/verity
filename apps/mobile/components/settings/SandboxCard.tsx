// The Sandbox page's one card: what the sandbox is and how it is, then whatever
// needs the reader, then what they can do. A problem is one line that opens its
// detail, never the server's message in place.
import {
  sandboxNoticeSubtitle,
  type SandboxNotice,
  type SandboxStorageShortfall,
} from '@verity/mobile';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Button, Card, CardHero, Group, Row, Sheet, StatusDot, StatusTag, Text } from '../ui';
import { Disclosure } from '../ui/Disclosure';
import type { IconName } from '../Icon';
import type { StatusIntent } from '../ui/Status';

export interface SandboxCardAction {
  label: string;
  icon: IconName;
  onPress: () => void;
  accessibilityLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  /** The one action the current state calls for, such as Repair. */
  primary?: boolean;
}

export interface SandboxCardNotice {
  notice: SandboxNotice;
  /** Offered in the detail sheet when the failed action can be run again. */
  retry?: (() => void) | undefined;
}

export interface SandboxCardUpdate {
  diagnostics?: string | undefined;
  title: string;
  detail?: string | undefined;
  action?:
    | {
        label: string;
        onPress: () => void;
        loading: boolean;
        disabled: boolean;
        /** A long label gets its own full-width row instead of squeezing the text. */
        below?: boolean;
      }
    | undefined;
}

const noticeKey = (notice: SandboxNotice) => `${notice.kind}\n${notice.detail}`;
const gib = (value: number) => `${String(value)} GiB`;
const value = (text: string) => <Text variant="bodySmall">{text}</Text>;
const count = (amount: number, noun: string) =>
  `${String(amount)} ${noun}${amount === 1 ? '' : 's'}`;

function cleanupLine(reclaimed: NonNullable<SandboxStorageShortfall['reclaimed']>): string {
  const { containers, images, buildCacheGiB } = reclaimed;
  if (containers === 0 && images === 0 && buildCacheGiB === 0)
    return 'Cleanup ran first and found nothing it could remove.';
  return `Cleanup ran first and removed ${count(containers, 'stopped container')}, ${count(images, 'image')} and ${gib(buildCacheGiB)} of build cache.`;
}

function StorageFigures({ storage }: { storage: SandboxStorageShortfall }) {
  return (
    <>
      <Group>
        <Row title="Free on the server" trailing={value(gib(storage.availableGiB))} />
        <Row title="Needed" trailing={value(gib(storage.neededGiB))} />
      </Group>
      <Group>
        {storage.parts.map((part) => (
          <Row key={part.label} title={part.label} trailing={value(gib(part.gib))} />
        ))}
      </Group>
      {storage.reclaimed ? (
        <Text variant="bodySmall" tone="muted">
          {cleanupLine(storage.reclaimed)}
        </Text>
      ) : null}
    </>
  );
}

function NoticeSheet({ entry, onClose }: { entry: SandboxCardNotice; onClose: () => void }) {
  const { notice, retry } = entry;
  return (
    <Sheet
      visible
      title={notice.title}
      onClose={onClose}
      footer={
        retry ? (
          <Button
            label="Try again"
            fullWidth
            onPress={() => {
              onClose();
              retry();
            }}
          />
        ) : undefined
      }
    >
      <View style={styles.stack}>
        <Text variant="body" tone="muted">
          {notice.summary}
        </Text>
        {notice.storage ? <StorageFigures storage={notice.storage} /> : null}
        {/* The summary of a verification notice already is the whole message. */}
        {notice.kind === 'verification' ? null : (
          <Disclosure title="Technical details">
            <Text variant="footnote" tone="muted" selectable>
              {notice.detail}
            </Text>
          </Disclosure>
        )}
      </View>
    </Sheet>
  );
}

export function SandboxCard({
  status,
  needsRepair,
  localNetworkOpen = false,
  firewallDown,
  notices,
  update,
  actions,
  progress,
  version,
  now,
}: {
  status: { intent: StatusIntent; label: string };
  /** The sandbox failed to start: the badge then no longer reads as protected. */
  needsRepair: boolean;
  /** The server could not close the local network, so the badge must not promise it. */
  localNetworkOpen?: boolean;
  /** The sandbox could not start because the firewall does not answer. The card then
   *  says only that; the row leads to its settings for whoever may open them. */
  firewallDown?: { onOpen?: (() => void) | undefined } | undefined;
  notices: SandboxCardNotice[];
  update?: SandboxCardUpdate | undefined;
  actions: SandboxCardAction[];
  /** Something still under way, such as a rebuild that outlived its request. */
  progress?: string | undefined;
  version?: string | undefined;
  /** Injectable clock for the "Today" in a notice's line (tests). */
  now?: Date;
}) {
  // By kind and message: the list is rebuilt whenever the project is read
  // again, so a position could come to mean another problem while its sheet is
  // open — and its "Try again" another action.
  const [open, setOpen] = useState<string | undefined>(undefined);
  const opened = notices.find((entry) => noticeKey(entry.notice) === open);
  // A warning about the sandbox itself, or an outdated verification, is listed
  // right below the badge; the badge must not read as assured beside it.
  const unverified = notices.some(
    ({ notice }) => notice.kind === 'warning' || notice.kind === 'verification',
  );
  const hero = firewallDown ? (
    <CardHero
      key="hero"
      testID="sandbox-hero"
      icon="lock"
      tone="neutral"
      title="Sandbox couldn’t start"
      detail="It can start again once the firewall responds."
    />
  ) : (
    <CardHero
      key="hero"
      testID="sandbox-hero"
      icon="lock"
      tone={needsRepair || unverified || localNetworkOpen ? 'neutral' : 'ready'}
      title={localNetworkOpen ? 'Local network is open' : 'Protected'}
      detail={
        localNetworkOpen
          ? 'Agents work in here. They cannot reach other projects, but they can reach devices on your local network without asking.'
          : 'Agents work in here. They cannot reach your server or other projects.'
      }
      status={<StatusTag intent={status.intent} label={status.label} tag />}
    />
  );
  const sections: ReactNode[] = [
    hero,
    ...(firewallDown
      ? [
          <Row
            key="firewall"
            title="Firewall"
            leading={{ icon: 'shield' }}
            trailing={<StatusDot intent="needsSetup" label="Unreachable" />}
            accessibilityLabel="Firewall, Unreachable"
            {...(firewallDown.onOpen ? { navigates: true, onPress: firewallDown.onOpen } : {})}
          />,
        ]
      : []),
    ...notices.map(({ notice }) => (
      <Row
        key={`notice-${noticeKey(notice)}`}
        title={notice.title}
        subtitle={sandboxNoticeSubtitle(notice, now)}
        leading={{ dot: 'needsSetup' }}
        navigates
        onPress={() => setOpen(noticeKey(notice))}
      />
    )),
  ];
  if (update)
    sections.push(
      <View
        key="update"
        style={update.action?.below === true ? styles.updateStacked : styles.update}
      >
        <View style={update.action?.below === true ? undefined : styles.grow}>
          <Text variant="row">{update.title}</Text>
          {update.detail ? (
            <Text variant="bodySmall" tone="muted">
              {update.detail}
            </Text>
          ) : null}
          {update.diagnostics ? (
            <Disclosure title="Technical details">
              <Text variant="footnote" tone="muted" selectable>
                {update.diagnostics}
              </Text>
            </Disclosure>
          ) : null}
        </View>
        {update.action ? (
          <Button
            label={update.action.label}
            accessibilityLabel="Update project sandbox"
            size="compact"
            variant="secondary"
            loading={update.action.loading}
            disabled={update.action.disabled}
            onPress={update.action.onPress}
            fullWidth={update.action.below === true}
          />
        ) : null}
      </View>,
    );
  if (actions.length > 0)
    sections.push(
      <View key="actions" style={styles.actions}>
        {actions.map((action) => (
          <View key={action.label} style={styles.grow}>
            <Button
              label={action.label}
              icon={action.icon}
              variant={action.primary ? 'primary' : 'secondary'}
              fullWidth
              {...(action.accessibilityLabel
                ? { accessibilityLabel: action.accessibilityLabel }
                : {})}
              loading={action.loading === true}
              disabled={action.disabled === true}
              onPress={action.onPress}
            />
          </View>
        ))}
      </View>,
    );
  const footer = [progress, update ? undefined : version].filter(Boolean).join('\n');
  if (footer)
    sections.push(
      <Text key="footer" variant="footnote" tone="faint" style={styles.center}>
        {footer}
      </Text>,
    );
  return (
    <>
      <Card stacked divided>
        {sections}
      </Card>
      {opened ? <NoticeSheet entry={opened} onClose={() => setOpen(undefined)} /> : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing.md },
  grow: { flex: 1, minWidth: 0 },
  update: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  updateStacked: { gap: theme.spacing.md },
  actions: { flexDirection: 'row', gap: theme.spacing.md },
  center: { textAlign: 'center' },
}));
