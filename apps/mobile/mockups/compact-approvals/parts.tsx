import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { approvalLeading } from '../../components/approval/approvalLeading';
import { Composer } from '../../components/composer/Composer';
import { Icon, type IconName } from '../../components/Icon';
import { ApprovalCard, Text, type ApprovalAction } from '../../components/ui';

const ignore = () => undefined;
const requests = {
  pending: {
    title: 'Credentials',
    badge: 'One run',
    deny: 'Deny',
    allow: 'Share both once',
  },
  logs: { title: 'Read logs', target: 'CoreDNS' },
  status: { title: 'Check job', target: 'Heey OCR sweep' },
  delay: { title: 'npm safety', badge: 'Project', deny: 'No delay', allow: 'Use 3-day delay' },
  exception: { title: 'Install now?', badge: 'Once', deny: 'Cancel', allow: 'Skip wait once' },
} as const;

function Fact({
  icon,
  label,
  detail,
  disclose = false,
  identifiers = false,
}: {
  icon: IconName;
  label: string;
  detail?: string;
  disclose?: boolean;
  identifiers?: boolean;
}) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.line}>
      <Icon name={icon} size={16} color={theme.colors.action} />
      <View style={styles.copy}>
        <Text variant={identifiers ? 'footnote' : 'bodySmall'} tone="default">
          {label}
        </Text>
        {detail && (
          <Text variant="footnote" tone="muted">
            {detail}
          </Text>
        )}
      </View>
      {disclose && <Icon name="chevron-down" size={16} color={theme.colors.textMuted} />}
    </View>
  );
}

type Credentials = { names: readonly string[]; source: string };
const sampleNames = ['TAILSCALE_AUTH_KEY_DEVCONTAINER', 'KUBECONFIG'];
const doppler = { names: sampleNames, source: 'From Doppler · heey-cluster / prd' };
export const builtin = { names: sampleNames, source: 'Stored in Verity' };

function Request({
  kind,
  expanded = false,
  credentials = doppler,
}: {
  credentials?: Credentials;
  kind: keyof typeof requests;
  expanded?: boolean;
}) {
  const item = requests[kind];
  const pending = 'allow' in item;
  const install = kind === 'delay' || kind === 'exception';
  const actions: ApprovalAction[] = pending
    ? [
        { label: item.deny, onPress: ignore },
        { label: item.allow, variant: 'primary', icon: 'check', onPress: ignore },
      ]
    : [];
  return (
    <ApprovalCard
      leading={
        kind === 'pending'
          ? approvalLeading('verity_secret_run')
          : { icon: install ? 'package' : 'terminal' }
      }
      title={item.title}
      attention={pending}
      status={
        pending
          ? { intent: 'needsSetup', label: item.badge }
          : { intent: 'ready', label: 'Allowed once' }
      }
      collapsible={!pending}
      expanded={pending || expanded}
      onDismiss={pending ? ignore : undefined}
      actions={actions}
      footer={
        !pending && !expanded ? (
          <Text variant="subtitle">heey-cluster-inspect · {item.target}</Text>
        ) : undefined
      }
    >
      <View style={styles.facts}>
        {kind === 'delay' ? (
          <>
            <Fact
              icon="clock"
              label="Wait 3 days after release"
              detail="For new npm versions in this project"
            />
            <View style={styles.rule} />
            <Fact icon="shield" label="Why wait?" detail="More time to spot unsafe packages." />
          </>
        ) : kind === 'exception' ? (
          <>
            <Fact
              icon="box"
              label="@agentclientprotocol/codex-acp"
              detail="Version 2.15.0 · npm ci"
            />
            <View style={styles.rule} />
            <Fact
              icon="clock"
              label="Released less than 3 days ago"
              detail="Wait ends Dec 17 at 14:15:37 UTC"
            />
          </>
        ) : (
          <>
            {pending ? (
              <Fact
                icon="terminal"
                label="Check the latest cluster job"
                detail="Program: heey-cluster-inspect"
                disclose
              />
            ) : (
              <Text variant="code">
                /usr/local/bin/heey-cluster-inspect log-window kube-system deployment coredns
                coredns all 1797358800 1797369000
              </Text>
            )}
            <View style={styles.rule} />
            {pending ? (
              <Fact
                icon="lock"
                label={credentials.names.join('\n')}
                detail={credentials.source}
                identifiers
              />
            ) : (
              <Fact
                icon="key"
                label={credentials.source.replace(/^From /u, '').replace(' / ', ' · ')}
                detail={credentials.names.join('\n')}
              />
            )}
          </>
        )}
      </View>
      {!install && (
        <Text variant="subtitle" tone={pending ? 'attention' : 'muted'}>
          {pending
            ? 'The program can read both credentials and keep a copy.'
            : 'You allowed this program to read both secrets.'}
        </Text>
      )}
    </ApprovalCard>
  );
}
export function Chat({
  mode,
  credentials = doppler,
}: {
  credentials?: Credentials;
  mode: 'pending' | 'history' | 'expanded' | 'delay' | 'exception';
}) {
  const delay = mode === 'delay';
  const install = delay || mode === 'exception';
  const pending = mode === 'pending';
  return (
    <View style={styles.root}>
      <View style={styles.chat}>
        <View style={styles.bubble}>
          <Text variant="body">
            {install
              ? 'Installiere die Abhängigkeiten und prüfe den Build.'
              : 'Prüfe den Cluster und melde mir Auffälligkeiten.'}
          </Text>
        </View>
        <Text variant="body">
          {install
            ? delay
              ? 'Soll ich neue Paketversionen erst nach drei Tagen zulassen?'
              : 'Für die Installation müsste ich die Wartefrist einmal überspringen.'
            : pending
              ? 'Ich möchte prüfen, ob der letzte Job in deep-ocr-automation fehlerfrei lief.'
              : 'Ich prüfe die CoreDNS-Logs und den letzten Bereinigungsjob von Heey OCR.'}
        </Text>
        {!install && !pending && (
          <View style={styles.stack}>
            <Request credentials={credentials} kind="logs" expanded={mode === 'expanded'} />
            <Request credentials={credentials} kind="status" />
          </View>
        )}
      </View>
      {(pending || install) && (
        <View style={styles.inset}>
          <Request
            credentials={credentials}
            kind={pending ? 'pending' : delay ? 'delay' : 'exception'}
          />
        </View>
      )}
      <View style={styles.input}>
        <Composer
          value=""
          onChangeText={ignore}
          onSend={ignore}
          canSend={false}
          placeholder="Message this agent…"
          voiceState="idle"
          onMic={ignore}
        />
      </View>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },

  inset: { paddingHorizontal: theme.spacing.lg },
  facts: {
    gap: theme.spacing.md,
    padding: theme.spacing.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: theme.radius.md,
  },
  copy: { flex: 1, gap: theme.spacing.xs },
  rule: { height: 1, backgroundColor: theme.colors.border, marginLeft: theme.spacing.xl },

  root: { flex: 1, backgroundColor: theme.colors.background },
  chat: { flex: 1, justifyContent: 'flex-end', padding: theme.spacing.lg, gap: theme.spacing.lg },
  stack: { gap: theme.spacing.md },

  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    padding: theme.spacing.md,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.spacing.lg,
  },
  input: { padding: theme.spacing.sm },
}));
