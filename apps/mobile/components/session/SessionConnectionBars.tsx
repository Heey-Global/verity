import type {
  CalendarSessionConnection,
  ContactsSessionConnection,
  GmailSessionConnection,
  SessionGoogleWorkspaceFile,
} from '@verity/mobile';
import type { ReactNode } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { GoogleService } from '../../lib/sessionGoogleAccess';
import { Icon, type IconName } from '../Icon';

type ServiceConnection =
  GmailSessionConnection | CalendarSessionConnection | ContactsSessionConnection | null;

const SERVICES: readonly { service: GoogleService; name: string; icon: IconName }[] = [
  { service: 'gmail', name: 'Gmail', icon: 'mail' },
  { service: 'calendar', name: 'Google Calendar', icon: 'calendar' },
  { service: 'contacts', name: 'Google Contacts', icon: 'users' },
];

const WORKSPACE_APP = { slides: 'Slides', sheets: 'Sheets', docs: 'Docs' } as const;
const WORKSPACE_ICON = { slides: 'monitor', sheets: 'grid', docs: 'file-text' } as const;

/**
 * The bars under the session header that name what the session works with in
 * Google: the Docs, Sheets or Slides file it edits, and the Gmail, Calendar and
 * Contacts access it was given. Those belong to an administrator's Google
 * account (ADR 0023 §1): a member still sees and opens the file, but neither
 * ends its editing nor sees or changes the connectors.
 */
export function SessionConnectionBars({
  administrator,
  workspaceFile,
  onStopEditing,
  between,
  connections,
  onChangeAccount,
  onDisable,
}: {
  administrator: boolean;
  workspaceFile: SessionGoogleWorkspaceFile | null;
  onStopEditing: () => void;
  /** Rendered after the file's bar, before the connectors' bars. */
  between?: ReactNode;
  connections: Record<GoogleService, ServiceConnection>;
  onChangeAccount: (service: GoogleService) => void;
  onDisable: (service: GoogleService) => void;
}) {
  const { theme } = useUnistyles();
  return (
    <>
      {workspaceFile !== null ? (
        <View style={styles.bar}>
          <Pressable
            style={styles.link}
            onPress={() => void Linking.openURL(workspaceFile.webViewLink).catch(() => undefined)}
            accessibilityRole="link"
            accessibilityLabel={`${workspaceFile.name}. Open in Google ${
              WORKSPACE_APP[workspaceFile.kind]
            }.`}
          >
            <Icon name={WORKSPACE_ICON[workspaceFile.kind]} size={16} color={theme.colors.action} />
            <Text style={styles.name} numberOfLines={1}>
              {workspaceFile.name}
              {workspaceFile.accountEmail ? ` · ${workspaceFile.accountEmail}` : ''} ↗
            </Text>
          </Pressable>
          {administrator ? (
            <Pressable
              onPress={onStopEditing}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Stop editing ${workspaceFile.name}`}
            >
              <Icon name="x" size={16} color={theme.colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {between}
      {administrator
        ? SERVICES.map(({ service, name, icon }) => {
            const connection = connections[service];
            if (!connection?.enabled) return null;
            return (
              <View key={service} style={styles.bar}>
                <Pressable
                  style={styles.link}
                  onPress={() => onChangeAccount(service)}
                  accessibilityRole="button"
                  accessibilityLabel={`Change ${name} account`}
                >
                  <Icon name={icon} size={16} color={theme.colors.action} />
                  <Text style={styles.name} numberOfLines={1}>
                    {name}
                    {connection.source === 'project' ? ' · Project access' : ''}
                    {connection.accountEmail ? ` · ${connection.accountEmail}` : ''}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => onDisable(service)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Disable ${name} for this chat`}
                >
                  <Icon name="x" size={16} color={theme.colors.textMuted} />
                </Pressable>
              </View>
            );
          })
        : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing.sm,
    minHeight: 40,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  link: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  name: {
    flex: 1,
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.semibold,
  },
}));
