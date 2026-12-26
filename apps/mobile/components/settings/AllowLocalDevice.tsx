import { useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { localNetworkLabel } from '../../lib/networkEgressTarget';
import { Button, Sheet, Text, TextField } from '../ui';

/** Allows a device on the operator's own network before a session asks for it. */
export function AllowLocalDevice({
  disabled,
  onAllow,
}: {
  disabled: boolean;
  onAllow: (target: { host: string; protocol: 'tcp'; port: number }) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [port, setPort] = useState('');
  const [problem, setProblem] = useState<'address' | 'port'>();
  const close = () => {
    setOpen(false);
    setAddress('');
    setPort('');
    setProblem(undefined);
  };
  const submit = () => {
    const host = address.trim();
    const number = Number(port.trim());
    if (localNetworkLabel(host) === undefined) return setProblem('address');
    if (!/^\d+$/u.test(port.trim()) || number < 1 || number > 65535) return setProblem('port');
    close();
    void onAllow({ host, protocol: 'tcp', port: number });
  };
  return (
    <>
      <Button
        label="Allow a local device"
        icon="plus"
        variant="secondary"
        disabled={disabled}
        onPress={() => setOpen(true)}
      />
      <Sheet
        visible={open}
        title="Allow a local device"
        onClose={close}
        footer={<Button label="Allow for this project" fullWidth onPress={submit} />}
      >
        <View style={styles.fields}>
          <TextField
            label="IP address"
            value={address}
            onChangeText={setAddress}
            placeholder="192.168.1.40"
            literal
            error={
              problem === 'address'
                ? {
                    title: 'Not a local address',
                    message: 'Enter the device’s IP address on your network or VPN.',
                  }
                : undefined
            }
          />
          <TextField
            label="Port"
            value={port}
            onChangeText={setPort}
            placeholder="445"
            keyboardType="number-pad"
            error={
              problem === 'port'
                ? { title: 'Not a port', message: 'Enter a number from 1 to 65535.' }
                : undefined
            }
          />
          <Text variant="bodySmall" tone="muted">
            Every session in this project can then reach this device on this port, until you remove
            the rule. For a device in your tailnet, enter its Tailscale address.
          </Text>
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.spacing.md },
}));
