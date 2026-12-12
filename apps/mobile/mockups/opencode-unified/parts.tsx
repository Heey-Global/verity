import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  Button,
  Card,
  Group,
  Row,
  SearchField,
  SectionHeader,
  Text,
  TextField,
  ToggleRow,
} from '../../components/ui';

export { ignore, ProviderMark } from '../ai-accounts/parts';
import { ignore } from '../ai-accounts/parts';

/** A sample of what an OpenAI-compatible provider lists; display names as the app derives them. */
export const MODELS: { id: string; name: string; enabled: boolean }[] = [
  { id: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5', enabled: true },
  { id: 'deepseek-v3.2', name: 'Deepseek V3.2', enabled: true },
  { id: 'gpt-oss-120b', name: 'GPT OSS 120B', enabled: true },
  { id: 'qwen3-coder-480b', name: 'Qwen3 Coder 480B', enabled: true },
  { id: 'aion-2.0', name: 'Aion 2.0', enabled: false },
  { id: 'chatgpt-image-latest', name: 'Chatgpt Image Latest', enabled: false },
];
export const MODEL_TOTAL = 214;
export const MODEL_ENABLED = 4;

/** One titled block of the screen: heading, optional explanation, content. */
export function Section({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.section}>
      <SectionHeader title={title} />
      {intro === undefined ? null : (
        <Text variant="bodySmall" tone="muted">
          {intro}
        </Text>
      )}
      {children}
    </View>
  );
}

/** Name, address and key — the same fields for a person's own provider and the shared one. */
export function ConnectionSection({
  intro,
  name = '',
  baseUrl = '',
  saved = false,
  action,
}: {
  intro: string;
  name?: string;
  baseUrl?: string;
  /** An existing provider keeps its key unless a new one is entered. */
  saved?: boolean;
  /** Shown inside the card for an existing provider: checks and saves changed fields. */
  action?: boolean;
}) {
  const [label, setLabel] = useState(name);
  const [address, setAddress] = useState(baseUrl);
  const [apiKey, setApiKey] = useState('');
  return (
    <Section title="Connection" intro={intro}>
      <Card stacked>
        <TextField
          label="Name"
          value={label}
          onChangeText={setLabel}
          placeholder="e.g. OpenRouter"
          help="Shown in the model picker, so you can tell providers apart."
        />
        <TextField
          label="Provider address"
          value={address}
          onChangeText={setAddress}
          placeholder="https://api.example.com/v1"
          keyboardType="url"
          help="The OpenAI-compatible base URL from the provider's documentation, usually ending in /v1."
        />
        <TextField
          label="API key"
          value={apiKey}
          onChangeText={setApiKey}
          {...(saved ? { placeholder: 'Leave blank to keep it' } : {})}
          secret
          help="Stored encrypted on your Verity server and never shown again."
        />
        {action ? (
          <Button label="Check and save" variant="secondary" disabled onPress={ignore} fullWidth />
        ) : null}
      </Card>
    </Section>
  );
}

/** Which of the provider's models sessions offer. New ones start enabled. */
export function ModelsSection({ intro }: { intro: string }) {
  const [query, setQuery] = useState('');
  return (
    <Section title="Models" intro={intro}>
      <Group>
        <Row
          title={`${String(MODEL_ENABLED)} of ${String(MODEL_TOTAL)} enabled`}
          trailing={<Button label="Enable all" size="small" variant="secondary" onPress={ignore} />}
        />
      </Group>
      <SearchField value={query} onChangeText={setQuery} placeholder="Search models" />
      <Group>
        {MODELS.map((model) => (
          <ToggleRow
            key={model.id}
            title={model.name}
            subtitle={model.id}
            value={model.enabled}
            onValueChange={ignore}
          />
        ))}
      </Group>
    </Section>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing.sm },
}));
