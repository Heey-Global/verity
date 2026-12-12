import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { groupModelsByEngine, modelDisplayName } from '@verity/mobile';

import { createVerityClient } from '../../lib/client';
import { openCodeConnectionLabels } from '../../lib/openCodeConnectionLabels';
import { Icon } from '../Icon';
import { Sheet } from '../ui';
import { tint } from '../ui/tint';

const MARK = require('../../assets/brand/verity-v-mark.png') as number;
// The mark's artwork is wider than tall.
const MARK_RATIO = 240 / 168;
// Width of the signature-to-action edge around the pane.
const EDGE = 2;

/**
 * Verity's place in a live meeting (docs/design-system.md § 5.8): the one surface on the
 * screen with a signature-to-action edge and glow, so what appears inside reads as a
 * participant speaking up rather than as another list.
 */
export function VerityPane({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  const { theme } = useUnistyles();
  const colors = theme.colors;
  const gradient = useId();
  const radius = theme.radius.card + 4;
  // The edge is a gradient fill behind a content layer inset by its width. Nothing is
  // measured, so the edge cannot drift from the content when layout settles late (web).
  return (
    <View testID="verity-pane" style={[styles.pane, { borderRadius: radius }]}>
      {/* The View carries the absolute fill: on web a Unistyles style on the Svg itself
          is dropped, and the edge would take layout space above the content. */}
      <View
        pointerEvents="none"
        style={styles.edge}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={colors.signature} />
              <Stop offset="1" stopColor={colors.action} />
            </LinearGradient>
          </Defs>
          <Rect
            x={0}
            y={0}
            width="100%"
            height="100%"
            rx={radius}
            ry={radius}
            fill={`url(#${gradient})`}
          />
        </Svg>
      </View>
      <View style={[styles.inner, { borderRadius: radius - EDGE }]}>
        <View style={styles.header}>
          <Image
            source={MARK}
            accessibilityIgnoresInvertColors
            style={{ width: 28, height: 28 / MARK_RATIO }}
          />
          <Text style={styles.name} accessibilityRole="header">
            Verity
          </Text>
        </View>
        <ScrollView
          style={styles.fill}
          contentContainerStyle={styles.cards}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
        {footer}
      </View>
    </View>
  );
}

/** The question field at the foot of Verity's pane, with the model meeting answers use. */
export function AskVerityField({
  value,
  onChangeText,
  onSubmit,
  sending,
  model,
  onPickModel,
}: {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  sending: boolean;
  /** The model meeting requests run on; hidden until it is known. */
  model: string | undefined;
  onPickModel: () => void;
}) {
  const { theme } = useUnistyles();
  const colors = theme.colors;
  const disabled = !value.trim() || sending;
  return (
    <View style={styles.field}>
      <Image
        source={MARK}
        accessibilityIgnoresInvertColors
        style={{ width: 22, height: 22 / MARK_RATIO }}
      />
      <TextInput
        accessibilityLabel="Ask Verity about this meeting"
        placeholder="Ask Verity…"
        placeholderTextColor={colors.textFaint}
        multiline
        submitBehavior="submit"
        returnKeyType="send"
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={disabled ? undefined : onSubmit}
        style={styles.input}
      />
      {model ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Model for meeting answers: ${modelDisplayName(model)}. Tap to switch.`}
          hitSlop={6}
          onPress={onPickModel}
          style={styles.modelChip}
        >
          <Text style={styles.modelText} numberOfLines={1}>
            {modelDisplayName(model)}
          </Text>
          <Icon name="chevron-down" size={14} color={colors.textMuted} />
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Ask Verity in meeting"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onSubmit}
        style={[styles.send, disabled && styles.sendDisabled]}
      >
        {sending ? (
          <ActivityIndicator size="small" color={colors.action} />
        ) : (
          <Icon name="arrow-up" size={18} color={colors.action} />
        )}
      </Pressable>
    </View>
  );
}

/** Picks the model for this meeting's answers; the chat keeps its own model. */
export function MeetingModelSheet({
  visible,
  models,
  selected,
  onPick,
  onClose,
}: {
  visible: boolean;
  models: string[];
  selected: string | undefined;
  onPick: (model: string) => void;
  onClose: () => void;
}) {
  const [modelProviderNames, setModelProviderNames] = useState<Record<string, string>>({});
  const hasNamedProviders = models.some((model) => model.startsWith('verity-'));
  useEffect(() => {
    if (!visible || !hasNamedProviders) return;
    const client = createVerityClient();
    if (!client) return;
    let active = true;
    void client
      .listProviderConnections()
      .then(({ connections }) => {
        if (!active) return;
        setModelProviderNames(
          Object.fromEntries(
            openCodeConnectionLabels(connections).map(({ prefix, label }) => [
              prefix.slice(0, -1),
              label,
            ]),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [visible, hasNamedProviders]);

  const { theme } = useUnistyles();
  const colors = theme.colors;
  return (
    <Sheet visible={visible} title="Model for this meeting" onClose={onClose}>
      <ScrollView style={styles.sheetList}>
        {groupModelsByEngine(models).map((group) => (
          <View key={group.engine}>
            <Text style={styles.sheetGroup}>{group.engine}</Text>
            {group.models.map((model) => {
              const current = model === selected;
              const provider = model.split('/', 1)[0]!;
              const source =
                provider === 'verity'
                  ? 'Default provider'
                  : provider.startsWith('verity-')
                    ? (modelProviderNames[provider] ?? `Provider ${provider.slice(7, 15)}`)
                    : undefined;
              const title = modelDisplayName(model);
              const duplicate =
                source !== undefined &&
                group.models.some(
                  (candidate) =>
                    candidate !== model &&
                    candidate.startsWith(`${provider}/`) &&
                    modelDisplayName(candidate) === title,
                );
              const label = [duplicate ? model.slice(provider.length + 1) : title, source]
                .filter(Boolean)
                .join(' · ');
              return (
                <Pressable
                  key={model}
                  accessibilityRole="button"
                  accessibilityState={{ selected: current }}
                  accessibilityLabel={`Use ${label}${current ? ', current' : ''}`}
                  onPress={() => onPick(model)}
                  style={({ pressed }) => [styles.sheetRow, pressed && styles.sheetRowPressed]}
                >
                  <Text style={styles.sheetRowText}>{label}</Text>
                  {current ? <Icon name="check" size={18} color={colors.action} /> : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => {
  const colors = theme.colors;
  return {
    pane: {
      flex: 1,
      padding: EDGE,
      // Android draws elevation only for a view with a background; the edge covers it.
      backgroundColor: colors.surface,
      // The pane's glow is Verity's: signature, like every brand moment.
      shadowColor: colors.signature,
      ...theme.elevation.glow,
    },
    edge: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    inner: {
      flex: 1,
      backgroundColor: colors.surface,
      padding: theme.spacing.lg,
      gap: theme.spacing.md,
    },
    fill: { flex: 1 },
    header: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
    name: { ...theme.typography.title, color: colors.text },
    cards: { gap: theme.spacing.md, paddingBottom: theme.spacing.sm },
    field: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingLeft: theme.spacing.md,
      paddingRight: theme.spacing.xs,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.radius.control,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceAlt,
    },
    input: {
      ...theme.typography.body,
      flex: 1,
      maxHeight: 120,
      color: colors.text,
      paddingVertical: theme.spacing.sm,
    },
    modelChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xxs,
      maxWidth: 160,
    },
    modelText: { ...theme.typography.subtitle, color: colors.textMuted },
    send: {
      width: 40,
      height: 40,
      borderRadius: theme.radius.control,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: tint(colors.action, 'fill'),
      borderWidth: 1,
      borderColor: tint(colors.action, 'border'),
    },
    sendDisabled: { opacity: 0.4 },
    sheetList: { maxHeight: 420 },
    sheetGroup: {
      ...theme.typography.label,
      color: colors.textMuted,
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.xs,
    },
    sheetRow: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: theme.spacing.xs,
    },
    sheetRowPressed: { backgroundColor: tint(colors.text, 'neutral') },
    sheetRowText: { ...theme.typography.body, color: colors.text },
  };
});
