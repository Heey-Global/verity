import { Children, useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { tint } from './tint';

const MAX_LINES = 6;

/**
 * A labelled text field (docs/design-system.md § 5.3). The label sits above the
 * field; focus draws the `action` border and ring. An error keeps the entered
 * text in place and explains it in a hint box below — saving the value stays the
 * caller's job and must not happen while `error` is set.
 *
 * `secret` masks the value behind a reveal control and asks the platform not to
 * offer it to the password manager; `multiline` grows up to six lines, or
 * between `lines.min` and `lines.max` for a document-sized text.
 */
export function TextField({
  label,
  value,
  onChangeText,
  onBlur,
  onSubmitEditing,
  placeholder,
  error,
  secret = false,
  multiline = false,
  lines,
  disabled = false,
  keyboardType,
  literal: literalInput = false,
  autoFocus,
  maxLength,
  accessibilityLabel,
  labelAccessory,
  inline = false,
  help,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  onBlur?: () => void;
  onSubmitEditing?: () => void;
  placeholder?: string;
  error?: { title: string; message: string } | undefined;
  secret?: boolean;
  multiline?: boolean;
  /** With `multiline`: the field opens at `min` lines and grows to `max`. */
  lines?: { min: number; max: number };
  disabled?: boolean;
  keyboardType?: 'default' | 'url' | 'email-address' | 'number-pad';
  /** Input that must arrive exactly as typed (a pasted certificate): no
   *  capitalization, correction or spell check. Implied by `secret`, `url`
   *  and `email-address`. */
  literal?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  /** When the visible label alone would be ambiguous to VoiceOver. */
  accessibilityLabel?: string;
  /** A status beside the label, e.g. whether a write-only secret is stored. */
  labelAccessory?: ReactNode;
  /** Text edited in place inside a card that already names it: no visible
   *  label and no field chrome, so the text reads like the card's other
   *  content. `label` still names the field for VoiceOver. */
  inline?: boolean;
  /** One quiet sentence under the field on what it is for; an error replaces it. */
  help?: string;
}) {
  const { theme } = useUnistyles();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const masked = secret && !revealed;
  const literal =
    literalInput || secret || keyboardType === 'url' || keyboardType === 'email-address';
  return (
    <View style={styles.wrap}>
      {inline ? null : labelAccessory !== undefined ? (
        <View style={styles.labelRow}>
          <Text style={styles.label}>{label}</Text>
          {labelAccessory}
        </View>
      ) : (
        <Text style={styles.label}>{label}</Text>
      )}
      <View
        // The focus shadow creates a Fabric stacking context. Keep it present
        // before focus too, so the native input is not reparented and blurred.
        collapsable={false}
        style={[
          styles.field,
          multiline ? styles.multiline : null,
          focused && !inline ? styles.focused : null,
          error !== undefined && !focused ? styles.error : null,
          inline ? styles.inline : null,
          disabled ? styles.disabled : null,
        ]}
      >
        <TextInput
          style={[
            styles.input,
            secret ? styles.mono : null,
            multiline ? styles.inputMulti : null,
            multiline && lines
              ? {
                  minHeight: theme.typography.body.lineHeight * lines.min,
                  maxHeight: theme.typography.body.lineHeight * lines.max,
                }
              : null,
          ]}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            onBlur?.();
          }}
          onSubmitEditing={onSubmitEditing}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.textFaint}
          editable={!disabled}
          multiline={multiline}
          secureTextEntry={masked}
          // A revealed key is still a key: Android keyboards must not learn it.
          keyboardType={
            secret && revealed && Platform.OS === 'android' ? 'visible-password' : keyboardType
          }
          autoFocus={autoFocus}
          maxLength={maxLength}
          // Keys, addresses and emails must arrive exactly as typed; prose keeps
          // the platform's capitalization, correction and spell check.
          {...(literal
            ? { autoCapitalize: 'none' as const, autoCorrect: false, spellCheck: false }
            : {})}
          // A key or token is not an account password: ask the platform to keep
          // it out of autofill and the save prompt. This is a hint, not a
          // guarantee — browsers ignore it on masked inputs.
          {...(secret
            ? {
                textContentType: 'none' as const,
                autoComplete: 'off' as const,
                importantForAutofill: 'no' as const,
              }
            : {})}
          accessibilityLabel={accessibilityLabel ?? label}
          accessibilityHint={error !== undefined ? error.message : help}
          accessibilityState={{ disabled }}
        />
        {secret ? (
          <Pressable
            onPress={() => setRevealed((shown) => !shown)}
            accessibilityRole="button"
            accessibilityLabel={
              revealed
                ? `Hide ${accessibilityLabel ?? label}`
                : `Show ${accessibilityLabel ?? label}`
            }
            hitSlop={8}
            style={styles.reveal}
          >
            <Icon name={revealed ? 'eye-off' : 'eye'} size={18} color={theme.colors.textFaint} />
          </Pressable>
        ) : null}
      </View>
      {error !== undefined ? (
        <HintBox title={error.title} message={error.message} />
      ) : help !== undefined ? (
        <Text style={styles.help} importantForAccessibility="no" accessibilityElementsHidden>
          {help}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The red hint box under a field or in a flow: a short bold title and one
 * sentence. Announced as an alert so the problem is heard, not just seen.
 *
 * `children` are the steps that resolve it (a footnote, buttons). They stay
 * separately focusable, so the box is then not collapsed into one element —
 * a button inside a single accessible view cannot be activated by a screen
 * reader.
 *
 * `icon` names what the problem is about where that reads faster than the
 * generic alert mark, e.g. `key` for a credential.
 */
export function HintBox({
  title,
  message,
  icon = 'alert-circle',
  children,
}: {
  title: string;
  message: string;
  icon?: IconName;
  children?: ReactNode;
}) {
  const { theme } = useUnistyles();
  const actionable = Children.toArray(children).length > 0;
  return (
    <View
      style={styles.hint}
      accessible={!actionable}
      accessibilityRole="alert"
      {...(actionable ? {} : { accessibilityLabel: `${title}. ${message}` })}
      accessibilityLiveRegion="polite"
    >
      <Icon name={icon} size={18} color={theme.colors.attention} />
      <View style={styles.hintBody}>
        <Text style={styles.hintTitle}>{title}</Text>
        <Text style={styles.hintMessage}>{message}</Text>
        {actionable ? <View style={styles.hintActions}>{children}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { gap: theme.spacing.sm - theme.spacing.xxs },
  label: { ...theme.typography.subtitle, color: theme.colors.textMuted },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing.sm,
  },
  field: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.md,
    paddingHorizontal: theme.spacing.md + theme.spacing.xxs,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  multiline: { alignItems: 'flex-start', paddingVertical: theme.spacing.md },
  focused: {
    borderColor: theme.colors.action,
    // The 3 px ring: a spread shadow on web, an outline-colored glow natively.
    ...Platform.select({
      web: { boxShadow: `0 0 0 3px ${tint(theme.colors.action, 'ring')}` },
      default: {
        shadowColor: theme.colors.action,
        shadowOpacity: 0.2,
        shadowRadius: 3,
        shadowOffset: { width: 0, height: 0 },
      },
    }),
  },
  error: { borderColor: tint(theme.colors.attention, 'border') },
  disabled: { opacity: 0.4 },
  inline: {
    minHeight: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
  },
  input: {
    flex: 1,
    minHeight: 44,
    color: theme.colors.text,
    fontFamily: theme.typography.body.fontFamily,
    fontSize: theme.typography.body.fontSize,
    // No lineHeight on a single line: iOS would push text and caret off center.
    // TextInput adds its own vertical padding on Android; the field owns spacing.
    paddingVertical: 0,
  },
  inputMulti: {
    lineHeight: theme.typography.body.lineHeight,
    minHeight: theme.typography.body.lineHeight * 2,
    maxHeight: theme.typography.body.lineHeight * MAX_LINES,
    textAlignVertical: 'top',
  },
  mono: { fontFamily: theme.fonts.mono, letterSpacing: 0.6 },
  reveal: { minHeight: 44, justifyContent: 'center' },
  hint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.sm + theme.spacing.xxs,
    padding: theme.spacing.md,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: tint(theme.colors.attention, 'border'),
    backgroundColor: tint(theme.colors.attention, 'neutral'),
  },
  hintBody: { flex: 1, gap: theme.spacing.xxs },
  hintActions: { gap: theme.spacing.sm, marginTop: theme.spacing.sm },
  hintTitle: {
    ...theme.typography.body,
    fontFamily: theme.fonts.semibold,
    color: theme.colors.text,
  },
  hintMessage: { ...theme.typography.subtitle, color: theme.colors.textMuted },
  help: { ...theme.typography.footnote, color: theme.colors.textMuted },
}));
