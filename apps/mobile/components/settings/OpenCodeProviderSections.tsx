// The sections every OpenCode provider screen shares: a person's own account,
// the shared access an administrator hands out and the instance provider all
// read the same — what the connection is, what each field is for, and which of
// the provider's models sessions offer.
import { modelDisplayName } from '@verity/mobile';
import { useRef, useState, type ReactNode } from 'react';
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
} from '../ui';

/** One titled block: heading, an optional sentence on what it is for, then its content. */
export function OpenCodeSection({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: string | undefined;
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

export interface OpenCodeConnectionValues {
  label: string;
  baseUrl: string;
  apiKey: string;
}

/**
 * Name, address and key. `keepsKey` says an existing provider keeps its stored
 * key while the field stays empty; `action` sits under the fields of a provider
 * that already exists, to check and save a change.
 */
export function OpenCodeConnectionSection({
  intro,
  values,
  onChange,
  keepsKey = false,
  action,
  disabled = false,
  withName = true,
}: {
  intro: string;
  values: OpenCodeConnectionValues;
  onChange: (values: OpenCodeConnectionValues) => void;
  keepsKey?: boolean;
  action?: ReactNode;
  disabled?: boolean;
  /** Without it on servers that keep one unnamed OpenCode account. */
  withName?: boolean;
}) {
  return (
    <OpenCodeSection title="Connection" intro={intro}>
      <Card stacked>
        {withName ? (
          <TextField
            label="Name"
            value={values.label}
            onChangeText={(label) => onChange({ ...values, label })}
            placeholder="e.g. OpenRouter"
            help="Shown in the model picker, so you can tell providers apart."
            disabled={disabled}
          />
        ) : null}
        <TextField
          label="Provider address"
          value={values.baseUrl}
          onChangeText={(baseUrl) => onChange({ ...values, baseUrl })}
          placeholder="https://api.example.com/v1"
          keyboardType="url"
          help="The OpenAI-compatible base URL from the provider's documentation, usually ending in /v1."
          disabled={disabled}
        />
        <TextField
          label="API key"
          value={values.apiKey}
          onChangeText={(apiKey) => onChange({ ...values, apiKey })}
          {...(keepsKey ? { placeholder: 'Leave blank to keep it' } : {})}
          secret
          help="Stored encrypted on your Verity server and never shown again."
          disabled={disabled}
        />
        {action}
      </Card>
    </OpenCodeSection>
  );
}

/** Before a provider is connected there is nothing to choose yet. */
export function OpenCodeModelsPending() {
  return (
    <OpenCodeSection title="Models">
      <Group>
        <Row
          leading={{ icon: 'info', quiet: true }}
          title="Loaded after connecting"
          subtitle="Verity asks the provider for its models. You then choose which ones sessions offer."
        />
      </Group>
    </OpenCodeSection>
  );
}

/**
 * How a model reads in the list. A routed id such as `openai/gpt-oss` keeps its
 * prefix: the display name would drop it, and two providers' models of the same
 * name would become indistinguishable — to the eye and to VoiceOver alike.
 */
const modelTitle = (model: string) => (model.includes('/') ? model : modelDisplayName(model));
const modelSubtitle = (model: string) => (modelTitle(model) === model ? undefined : model);

const matches = (model: string, query: string) => {
  const needle = query.trim().toLowerCase();
  return (
    needle === '' ||
    model.toLowerCase().includes(needle) ||
    modelDisplayName(model).toLowerCase().includes(needle)
  );
};

/**
 * Which of the provider's models sessions offer. Models are on unless switched
 * off, so the ones a provider lists later start on. Rows keep the order they
 * opened in — enabled first — so a switch never makes its row jump away.
 */
export function OpenCodeModelChoice({
  intro,
  catalog,
  disabled,
  onChange,
  editable = true,
  notice,
}: {
  intro: string;
  catalog: readonly string[];
  disabled: ReadonlySet<string>;
  onChange: (disabled: Set<string>) => void;
  editable?: boolean;
  /** Why the choice cannot be changed right now, shown above the list. */
  notice?: string | undefined;
}) {
  const [query, setQuery] = useState('');
  const opening = useRef<{ key: string; on: string[]; off: string[] } | null>(null);
  const key = catalog.join('\n');
  if (opening.current?.key !== key) {
    opening.current = {
      key,
      on: catalog.filter((model) => !disabled.has(model)),
      off: catalog.filter((model) => disabled.has(model)),
    };
  }
  const enabledCount = catalog.filter((model) => !disabled.has(model)).length;
  const allEnabled = enabledCount === catalog.length;
  // Two groups: the models that were on when the list opened, then the rest.
  const visibleOn = opening.current.on.filter((model) => matches(model, query));
  const visibleOff = opening.current.off.filter((model) => matches(model, query));
  const toggle = (model: string) => (
    <ToggleRow
      key={model}
      title={modelTitle(model)}
      subtitle={modelSubtitle(model)}
      value={!disabled.has(model)}
      disabled={!editable}
      onValueChange={(enabled) => {
        const next = new Set(disabled);
        if (enabled) next.delete(model);
        else next.add(model);
        onChange(next);
      }}
    />
  );

  if (catalog.length === 0)
    return (
      <OpenCodeSection title="Models" intro={intro}>
        <Group>
          <Row
            leading={{ icon: 'info', quiet: true }}
            title="No models listed"
            subtitle="The provider listed none. Save the connection again once it offers models."
          />
        </Group>
      </OpenCodeSection>
    );

  return (
    <OpenCodeSection title="Models" intro={intro}>
      {notice === undefined ? null : (
        <Text variant="bodySmall" tone="muted">
          {notice}
        </Text>
      )}
      <Group>
        <Row
          title={`${String(enabledCount)} of ${String(catalog.length)} enabled`}
          trailing={
            <Button
              label={allEnabled ? 'Disable all' : 'Enable all'}
              accessibilityLabel={allEnabled ? 'Disable all models' : 'Enable all models'}
              size="small"
              variant="secondary"
              disabled={!editable}
              onPress={() => onChange(allEnabled ? new Set(catalog) : new Set())}
            />
          }
        />
      </Group>
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder="Search models"
        accessibilityLabel="Search models"
      />
      {visibleOn.length + visibleOff.length === 0 ? (
        <Text variant="bodySmall" tone="muted">
          No models match your search.
        </Text>
      ) : null}
      {visibleOn.length === 0 ? null : <Group>{visibleOn.map(toggle)}</Group>}
      {visibleOn.length > 0 && visibleOff.length > 0 ? (
        <View testID="opencode-model-separator" style={styles.separator} />
      ) : null}
      {visibleOff.length === 0 ? null : <Group>{visibleOff.map(toggle)}</Group>}
    </OpenCodeSection>
  );
}

/** The models a member may use, as the administrator chose them; nothing to change. */
export function OpenCodeModelList({ intro, models }: { intro: string; models: readonly string[] }) {
  return (
    <OpenCodeSection title="Models" intro={intro}>
      <Group>
        {models.length === 0 ? (
          <Row title="No models enabled" subtitle="Ask your administrator to enable some." />
        ) : (
          models.map((model) => (
            <Row key={model} title={modelTitle(model)} subtitle={modelSubtitle(model)} />
          ))
        )}
      </Group>
    </OpenCodeSection>
  );
}

/**
 * Keeps a model choice in step with its saves. The switch moves at once; one
 * save runs at a time and the next sends only the latest choice, so an older
 * answer can never land after a newer one. Once the queue settles the screen
 * shows the last state `save` reloaded; a failed save leaves that one in place.
 */
export function useModelChoice(
  saved: readonly string[],
  save: (disabled: string[]) => Promise<void>,
  /** Reports a failed save; `undefined` clears an earlier one. */
  onError: (message: string | undefined) => void,
) {
  const [pending, setPending] = useState<Set<string> | null>(null);
  const queued = useRef<Set<string> | null>(null);
  const running = useRef(false);
  const current = pending ?? new Set(saved);

  const drain = async () => {
    running.current = true;
    try {
      while (queued.current !== null) {
        const next = queued.current;
        queued.current = null;
        try {
          onError(undefined);
          await save([...next].sort());
        } catch (caught) {
          onError(caught instanceof Error ? caught.message : 'Could not save the model choice');
        }
      }
    } finally {
      running.current = false;
      setPending(null);
    }
  };
  const change = (next: Set<string>) => {
    setPending(next);
    queued.current = next;
    if (!running.current) void drain();
  };
  return [current, change] as const;
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing.sm },
  separator: { height: theme.spacing.xs },
}));
