import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  engineLabel,
  groupModelsByEngine,
  modelDisplayName,
  modelRateLimited,
  partitionModels,
  type BranchSwitchRequest,
  type RateLimitNotice,
  type VerityClient,
} from '@verity/mobile';
import type { UseBranches } from '../../hooks/useBranches';
import { Icon } from '../Icon';
import { ResizableSheetPanel } from '../files/ResizableSheet';
import { SessionRepositories } from '../project/SessionRepositories';

// The branch switcher (#91): a bottom sheet listing the worktree's switchable
// branches + a "New branch" create row. Picking a branch (or creating one) calls
// switchTo, which keeps the session's chat and only moves its working branch. On
// the dirty-worktree case the sheet offers commit/stash retries inline. Rendered
// only while open, so its branch fetch runs only then.
export function BranchSwitcherSheet({
  client,
  sessionId,
  branches,
  canSwitch = true,
  onClose,
}: {
  client: VerityClient;
  sessionId: string;
  /** Switching, previewing and creating branches need Code in the project;
   *  without it the sheet only names the current branch. */
  canSwitch?: boolean;
  // Shared with the top chip (one source of truth) so a switch updates BOTH —
  // the chip's branch name and the sheet's list — not just the sheet.
  branches: UseBranches;
  onClose: () => void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const { current, switchable, previewable, loading, error, switchTo } = branches;

  // The in-flight branch name (existing or new) so we can disable the list +
  // spin the right row while a switch is resolving.
  const [pending, setPending] = useState<string | undefined>(undefined);
  const [newBranch, setNewBranch] = useState('');
  // A plain (non-dirty) switch error to surface inline.
  const [switchError, setSwitchError] = useState<string | undefined>(undefined);
  // The dirty-worktree prompt: which switch to retry with commit/stash. We hold
  // the original `switchTo` options so the retry targets the same branch.
  const [dirty, setDirty] = useState<{ opts: BranchSwitchRequest; label: string } | undefined>(
    undefined,
  );

  const run = useCallback(
    async (opts: BranchSwitchRequest, label: string): Promise<void> => {
      setPending(label);
      setSwitchError(undefined);
      setDirty(undefined);
      const result = await switchTo(opts);
      setPending(undefined);
      if (result.ok) {
        onClose();
        return;
      }
      if (result.dirty) {
        setDirty({ opts, label });
        return;
      }
      setSwitchError(result.message);
    },
    [switchTo, onClose],
  );

  const createNew = (): void => {
    const name = newBranch.trim();
    if (name.length === 0) return;
    void run({ newBranch: name }, name);
  };

  const busy = pending !== undefined;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        style={styles.sheetBackdrop}
        onPress={onClose}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel="Close switcher"
      />
      {/*
        The "new branch name" field is the last row of this sheet, so the
        keyboard lands squarely on it. The sheet has a dragged, animated height
        rather than a flexible one — shrinking it from the outside would fight
        the resize gesture — so it rides up with the keyboard instead. The
        `opened` offset gives back the home-indicator padding the sheet no
        longer needs once the keyboard occupies that strip.
      */}
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
        <ResizableSheetPanel>
          <Text style={styles.sheetTitle}>{canSwitch ? 'Switch branch' : 'Branch'}</Text>
          <ScrollView style={styles.sheetList} keyboardShouldPersistTaps="handled">
            <SessionRepositories client={client} sessionId={sessionId} />
            {error ? <Text style={styles.sheetError}>Couldn’t load branches: {error}</Text> : null}
            {switchError ? <Text style={styles.sheetError}>{switchError}</Text> : null}
            {loading && current === undefined ? (
              <View style={styles.sheetLoading}>
                <ActivityIndicator color={theme.colors.signature} />
              </View>
            ) : null}
            {current !== undefined ? (
              <View style={styles.sheetRow}>
                <View style={[styles.sheetDot, { backgroundColor: theme.colors.action }]} />
                <Text style={styles.sheetRowLabel} numberOfLines={1}>
                  {current}
                </Text>
                <Text style={styles.sheetCurrent}>current</Text>
              </View>
            ) : null}
            {canSwitch && !loading && !error && switchable.length === 0 ? (
              <Text style={styles.sheetEmpty}>No other branches — create one below.</Text>
            ) : null}
            {(canSwitch ? switchable : []).map((branch) => (
              <Pressable
                key={branch}
                style={({ pressed }) => [styles.sheetRow, pressed ? styles.sheetRowPressed : null]}
                onPress={() => void run({ branch }, branch)}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={`Switch to branch ${branch}`}
              >
                <View style={[styles.sheetDot, { backgroundColor: theme.colors.border }]} />
                <Text style={styles.sheetRowLabel} numberOfLines={1}>
                  {branch}
                </Text>
                {pending === branch ? <ActivityIndicator color={theme.colors.signature} /> : null}
              </Pressable>
            ))}
            {/* Preview a PR / pushed branch (#122): check out origin/<branch> DETACHED
              so the cockpit can see an open PR live, even one a sibling worktree is
              developing. Separate section from the local switch rows. */}
            {canSwitch && previewable.length > 0 ? (
              <>
                <Text style={styles.sheetSectionLabel}>Preview a PR / pushed branch</Text>
                {previewable.map((branch) => (
                  <Pressable
                    key={`preview:${branch}`}
                    style={({ pressed }) => [
                      styles.sheetRow,
                      pressed ? styles.sheetRowPressed : null,
                    ]}
                    onPress={() => void run({ preview: branch }, branch)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel={`Preview pushed branch ${branch}`}
                  >
                    {/* Signature dot marks a preview (detached) row vs a local switch. */}
                    <View style={[styles.sheetDot, { backgroundColor: theme.colors.signature }]} />
                    <Text style={styles.sheetRowLabel} numberOfLines={1}>
                      {branch}
                    </Text>
                    <Text style={styles.sheetCurrent}>preview</Text>
                    {pending === branch ? (
                      <ActivityIndicator color={theme.colors.signature} />
                    ) : null}
                  </Pressable>
                ))}
              </>
            ) : null}
          </ScrollView>

          {!canSwitch ? null : dirty ? (
            <View style={styles.dirtyPrompt}>
              <Text style={styles.dirtyText}>
                Uncommitted changes — keep them by committing or stashing before switching to{' '}
                {dirty.label}.
              </Text>
              <View style={styles.dirtyButtons}>
                <Pressable
                  style={({ pressed }) => [
                    styles.dirtyButton,
                    pressed ? styles.sheetRowPressed : null,
                  ]}
                  onPress={() => void run({ ...dirty.opts, onDirty: 'commit' }, dirty.label)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="Commit changes and switch"
                >
                  <Text style={[styles.dirtyButtonText, { color: theme.colors.signature }]}>
                    Commit &amp; switch
                  </Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.dirtyButton,
                    pressed ? styles.sheetRowPressed : null,
                  ]}
                  onPress={() => void run({ ...dirty.opts, onDirty: 'stash' }, dirty.label)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="Stash changes and switch"
                >
                  <Text style={[styles.dirtyButtonText, { color: theme.colors.signature }]}>
                    Stash &amp; switch
                  </Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.dirtyButton,
                    pressed ? styles.sheetRowPressed : null,
                  ]}
                  onPress={() => setDirty(undefined)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel"
                >
                  <Text style={styles.dirtyButtonText}>Cancel</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.sheetNew}>
              <TextInput
                style={styles.newBranchInput}
                value={newBranch}
                onChangeText={setNewBranch}
                placeholder="New branch name"
                placeholderTextColor={theme.colors.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                keyboardAppearance="dark"
                onSubmitEditing={createNew}
                accessibilityLabel="New branch name"
              />
              <Pressable
                style={({ pressed }) => [
                  styles.newBranchButton,
                  newBranch.trim().length === 0 || busy ? styles.newBranchButtonDisabled : null,
                  pressed ? styles.sheetRowPressed : null,
                ]}
                onPress={createNew}
                disabled={newBranch.trim().length === 0 || busy}
                accessibilityRole="button"
                accessibilityLabel="Create and switch to new branch"
              >
                {pending === newBranch.trim() && newBranch.trim().length > 0 ? (
                  <ActivityIndicator color={theme.colors.signature} />
                ) : (
                  <Text style={[styles.newBranchButtonText, { color: theme.colors.signature }]}>
                    Create
                  </Text>
                )}
              </Pressable>
            </View>
          )}
        </ResizableSheetPanel>
      </KeyboardStickyView>
    </Modal>
  );
}

/** One of a person's accounts of a provider, as the model picker groups by it. */
export interface EngineAccount {
  id: string;
  /** Name and kind, such as "Max 20x · Managed"; the group heading shows it. */
  label: string;
  selected: boolean;
  limitReached: boolean;
}

export interface EngineAccounts {
  /** The engine whose models are grouped by account ("Claude"). */
  engine: string;
  items: EngineAccount[];
  /** Whose an engine's single account is, beside its heading: OpenCode's
   *  provider and "Managed" or "Personal" ("OpenRouter · Managed"). */
  sources?: Readonly<Record<string, string>>;
  openCodeGroups?: { prefix: string; label: string; isDefault: boolean }[] | undefined;
}

function qualifiedDefaultOpenCodeModel(
  model: string | undefined,
  accounts: EngineAccounts | undefined,
  available: ReadonlySet<string>,
): string | undefined {
  if (!model?.startsWith('verity/')) return undefined;
  const account = accounts?.openCodeGroups?.find(({ isDefault }) => isDefault);
  if (account === undefined || account.prefix === 'verity/') return undefined;
  const qualified = account.prefix + model.slice('verity/'.length);
  return available.has(qualified) ? qualified : undefined;
}

// The engine/model picker for a RUNNING session (#switch-engine): a bottom sheet of
// the routable models, the current one marked. Picking one switches the session's
// backend from its next turn onward (the choice is persisted server-side). Mirrors
// the new-session ModelPickerSheet but reuses this screen's sheet styles, and each
// row shows the engine that model routes to so "Claude vs Codex" reads at a glance.
export function EngineSwitcherSheet({
  loading,
  error,
  models,
  modelOrder,
  moreModels,
  selected,
  busy,
  rateLimitNotice,
  excludedNote,
  accounts,
  onPick,
  onClose,
}: {
  loading: boolean;
  error: string | undefined;
  models: string[];
  modelOrder: string[];
  moreModels: string[];
  selected: string | undefined;
  busy: boolean;
  rateLimitNotice: RateLimitNotice | null;
  /** Why some agents are missing: the project turned them off. */
  excludedNote?: string | undefined;
  /** The person's accounts of one provider. With more than one, each becomes a
   *  group with that provider's models under it; a pick sets model and account
   *  for their next turn in this session. */
  accounts?: EngineAccounts | undefined;
  /** `account` is set when the pick was made under one of `accounts`. */
  onPick: (model: string, account?: string) => void;
  onClose: () => void;
}) {
  const { theme } = useUnistyles();
  const available = useMemo(() => new Set(models), [models]);
  const displayedSelection =
    qualifiedDefaultOpenCodeModel(selected, accounts, available) ?? selected;
  const partitionedModels = useMemo(
    () =>
      partitionModels(
        models.filter(
          (model) => qualifiedDefaultOpenCodeModel(model, accounts, available) === undefined,
        ),
        moreModels,
        modelOrder,
      ),
    [models, moreModels, modelOrder, accounts, available],
  );
  const [moreOpen, setMoreOpen] = useState(
    () => displayedSelection !== undefined && partitionedModels.more.includes(displayedSelection),
  );
  const selectedIsMore =
    displayedSelection !== undefined && partitionedModels.more.includes(displayedSelection);
  useEffect(() => {
    if (selectedIsMore) setMoreOpen(true);
  }, [selectedIsMore]);
  const renderModelRow = (m: string, account?: EngineAccount, provider?: string) => {
    const isSelected = m === displayedSelection && (account === undefined || account.selected);
    const modelEngine = engineLabel(m);
    const rateLimited =
      account !== undefined ? account.limitReached : modelRateLimited(rateLimitNotice, modelEngine);
    const disabled = busy || rateLimited;
    return (
      <Pressable
        key={account === undefined ? m : `${account.id}:${m}`}
        style={({ pressed }) => [
          styles.sheetRow,
          disabled ? styles.sheetRowDisabled : null,
          pressed && !disabled ? styles.sheetRowPressed : null,
        ]}
        onPress={() => onPick(m, account?.id)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityState={{ selected: isSelected, disabled }}
        accessibilityLabel={`Use model ${modelDisplayName(m)}, ${m}${
          provider === undefined && account === undefined ? '' : ` on ${provider ?? account?.label}`
        }${isSelected ? ', current' : ''}${rateLimited ? ', limit reached' : ''}`}
      >
        <View
          style={[
            styles.sheetDot,
            { backgroundColor: isSelected ? theme.colors.action : theme.colors.border },
          ]}
        />
        <Text style={styles.sheetRowLabel} numberOfLines={1}>
          {modelDisplayName(m)}
        </Text>
        {rateLimited ? (
          <Text style={styles.sheetLimited}>limit reached</Text>
        ) : isSelected ? (
          <Text style={styles.sheetCurrent}>current</Text>
        ) : null}
      </Pressable>
    );
  };
  // Several accounts of one provider: one group per account, its models under it.
  const renderGroups = (items: string[]) =>
    groupModelsByEngine(items)
      .flatMap(
        (
          group,
        ): {
          key: string;
          label: string;
          account?: EngineAccount;
          provider?: string;
          models: string[];
        }[] => {
          if (group.engine === 'OpenCode' && accounts?.openCodeGroups?.length) {
            const known = accounts.openCodeGroups.map(({ prefix, label }) => ({
              key: prefix,
              label: `OpenCode · ${label}`,
              provider: label,
              models: group.models.filter((model) => model.startsWith(prefix)),
            }));
            const other = group.models.filter(
              (model) => !accounts.openCodeGroups?.some(({ prefix }) => model.startsWith(prefix)),
            );
            return [
              ...known.filter(({ models }) => models.length > 0),
              ...(other.length === 0
                ? []
                : [{ key: group.engine, label: group.engine, models: other }]),
            ];
          }
          return accounts !== undefined &&
            accounts.engine === group.engine &&
            accounts.items.length > 1
            ? accounts.items.map((account) => ({
                key: `${group.engine}:${account.id}`,
                label: `${group.engine} · ${account.label}`,
                account,
                models: group.models,
              }))
            : [
                {
                  key: group.engine,
                  label: [group.engine, accounts?.sources?.[group.engine]]
                    .filter(Boolean)
                    .join(' · '),
                  models: group.models,
                },
              ];
        },
      )
      .map((entry, index) => (
        <View key={entry.key}>
          {index > 0 ? (
            <View style={styles.sheetModelSeparator} testID="model-group-separator" />
          ) : null}
          <Text style={styles.sheetSectionLabel}>{entry.label}</Text>
          {entry.models.map((m) => renderModelRow(m, entry.account, entry.provider))}
        </View>
      ));
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        style={styles.sheetBackdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close model picker"
      />
      <ResizableSheetPanel>
        <Text style={styles.sheetTitle}>Switch model</Text>
        <ScrollView style={styles.sheetList} keyboardShouldPersistTaps="handled">
          {loading || error || models.length === 0 ? (
            <Text style={styles.sheetEmpty}>
              {loading ? 'Loading models…' : (error ?? 'No models available.')}
            </Text>
          ) : null}
          {renderGroups(partitionedModels.primary)}
          {partitionedModels.more.length > 0 ? (
            <Pressable
              style={({ pressed }) => [
                styles.sheetRow,
                styles.moreModelsRow,
                pressed ? styles.sheetRowPressed : null,
              ]}
              onPress={() => setMoreOpen((open) => !open)}
              accessibilityRole="button"
              accessibilityState={{ expanded: moreOpen }}
              accessibilityLabel={`${moreOpen ? 'Hide' : 'Show'} more models`}
            >
              <Text style={styles.sheetRowLabel}>More models</Text>
              <Icon
                name={moreOpen ? 'chevron-down' : 'chevron-right'}
                size={18}
                color={theme.colors.textFaint}
              />
            </Pressable>
          ) : null}
          {moreOpen ? renderGroups(partitionedModels.more) : null}
          {excludedNote !== undefined ? (
            <Text style={styles.sheetExcludedNote}>{excludedNote}</Text>
          ) : null}
        </ScrollView>
      </ResizableSheetPanel>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  sheetBackdrop: {
    flex: 1,
    backgroundColor: theme.colors.scrim,
  },
  sheetTitle: {
    color: theme.colors.textMuted,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    textTransform: 'uppercase',
    marginBottom: theme.spacing.sm,
  },
  // Section header within the switcher list (e.g. the #122 preview section).
  sheetSectionLabel: {
    color: theme.colors.textFaint,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    textTransform: 'uppercase',
    marginTop: theme.spacing.md,
    marginBottom: theme.spacing.xs,
  },
  sheetList: {
    flex: 1,
  },
  sheetError: {
    color: theme.colors.attention,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.bodySmall.fontSize,
    paddingVertical: theme.spacing.sm,
  },
  sheetEmpty: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.bodySmall.fontSize,
    paddingVertical: theme.spacing.md,
  },
  sheetLoading: {
    paddingVertical: theme.spacing.lg,
    alignItems: 'center',
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.xs,
    borderRadius: theme.radius.md,
  },
  sheetRowPressed: {
    backgroundColor: theme.colors.surfaceAlt,
  },
  moreModelsRow: {
    marginTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  sheetModelSeparator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.border,
    marginTop: theme.spacing.sm,
  },
  sheetRowDisabled: {
    opacity: 0.55,
  },
  sheetDot: {
    width: 8,
    height: 8,
    borderRadius: theme.radius.pill,
  },
  sheetRowLabel: {
    flex: 1,
    color: theme.colors.text,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.row.fontSize,
  },
  sheetExcludedNote: {
    color: theme.colors.textFaint,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    marginTop: theme.spacing.md,
    paddingTop: theme.spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  sheetCurrent: {
    color: theme.colors.textFaint,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    textTransform: 'uppercase',
  },
  sheetLimited: {
    color: theme.colors.attention,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    textTransform: 'uppercase',
  },
  // The "New branch" row: a name input + a Create button, separated from the list.
  sheetNew: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  newBranchInput: {
    flex: 1,
    color: theme.colors.text,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.row.fontSize,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  newBranchButton: {
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radius.md,
  },
  newBranchButtonDisabled: {
    opacity: 0.4,
  },
  newBranchButtonText: {
    fontSize: theme.typography.row.fontSize,
    fontFamily: theme.fonts.bold,
  },
  // The inline dirty-worktree prompt: a message + commit/stash/cancel buttons,
  // shown in place of the new-branch row after a 409 "uncommitted changes".
  dirtyPrompt: {
    gap: theme.spacing.sm,
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  dirtyText: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: 20 * theme.fontScale,
  },
  dirtyButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
  },
  dirtyButton: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  dirtyButtonText: {
    color: theme.colors.textMuted,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.bold,
  },
}));
