import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { settingsStyles } from '../../components/settings/settingsStyles';
import { Button, Row, StatusDot, Text } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

/**
 * Device approval without a set-up flow of its own: the first "Allow" on a
 * protected secret sets the device up, and a further device is confirmed on
 * one that already approves by comparing six digits. Settings › App & Server
 * › Secret approvals only lists the devices.
 */

export const digits = '482 913';

const request = {
  tool: 'verity_http_request',
  input: {
    secretAlias: 'ATTENDEE_API_KEY',
    url: 'https://events.example.com/v1/attendees',
    method: 'GET',
    auth: { kind: 'static', header: 'Authorization', scheme: 'Bearer' },
  },
  secretSource: { project: '', config: '', builtin: true },
} as const;

/** The approval card as a session shows it, pinned above the composer. */
export function ApprovalCard({
  decided = false,
  browser = false,
  children,
}: {
  decided?: boolean;
  browser?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <View style={styles.page}>
        <SecretApprovalCard
          request={request}
          {...(decided ? { decision: 'once' as const } : {})}
          {...(browser
            ? {
                // A browser holds no approval key: it can deny, never allow.
                pendingDetails: (
                  <View style={styles.browserActions}>
                    <Text variant="footnote" tone="muted">
                      Protected secret. Approve it in the Verity app on your iPhone or iPad.
                    </Text>
                    <View style={styles.selfStart}>
                      <Button label="Deny" variant="secondary" onPress={ignore} />
                    </View>
                  </View>
                ),
              }
            : {
                actions: {
                  allowLabel: 'Allow once',
                  onceOnly: true,
                  allow: ignore,
                  deny: ignore,
                  deciding: false,
                  disabled: false,
                },
              })}
        />
      </View>
      {children}
    </>
  );
}

/** The six digits both devices show, large enough to compare at a glance. */
export function Digits() {
  return (
    <Text
      variant="display"
      style={styles.digits}
      accessibilityLabel={digits.replace(/\D/gu, '').split('').join(' ')}
    >
      {digits}
    </Text>
  );
}

export interface Device {
  name: string;
  icon: 'smartphone' | 'tablet';
  current?: boolean;
}

export const iphone: Device = { name: "Holger's iPhone", icon: 'smartphone' };
export const ipad: Device = { name: "Holger's iPad", icon: 'tablet' };

/** Settings › App & Server › Secret approvals. */
export function ApprovalsScreen({
  devices,
  removable,
  footnote,
  footer,
  children,
}: {
  devices: Device[];
  removable: boolean;
  footnote: string;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <SettingsScaffold
        title="Secret approvals"
        detail
        state={{ error: undefined, saving: false }}
        {...(footer !== undefined ? { footer } : {})}
      >
        <SettingsGroup
          title="Devices that approve"
          description="Protected secrets are used only after one of these devices allows it with Face ID or Touch ID."
        >
          <SettingsListPanel>
            {devices.map((device) => (
              <Row
                key={device.name}
                leading={{ icon: device.icon }}
                title={device.name}
                trailing={
                  device.current === true ? (
                    <StatusDot intent="ready" label="This device" />
                  ) : removable ? (
                    <Button label="Remove" variant="destructive" size="compact" onPress={ignore} />
                  ) : undefined
                }
              />
            ))}
          </SettingsListPanel>
          <Text style={settingsStyles.groupFootnote}>{footnote}</Text>
        </SettingsGroup>
      </SettingsScaffold>
      {children}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Pinned above the composer, as in a session.
  page: { flex: 1, padding: theme.spacing.lg, justifyContent: 'flex-end' },
  browserActions: { gap: theme.spacing.md },
  selfStart: { alignSelf: 'flex-start' },
  digits: { textAlign: 'center', color: theme.colors.text, paddingVertical: theme.spacing.md },
}));
