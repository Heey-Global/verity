import {
  type ProjectRecord,
  providerName,
  repositoryWebUrl,
  sandboxUpdateIndicator,
  projectTitle,
} from '@verity/mobile';
import { Link } from 'expo-router';
import { ActivityIndicator, Linking, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { projectAccess } from '../../lib/projectAccess';
import type { SessionProjectGroup } from '../../lib/projectGroups';
import { toneColor } from '../../theme/tokens';
import { CodeHostIcon } from '../CodeHostIcon';
import { Icon } from '../Icon';
import { tint } from '../ui/tint';

/**
 * The buttons at the end of a project's row on Home. Each one is offered only
 * to whom the server lets use it (ADR 0023 §1): starting a session needs
 * Execute, repairing the project's sandbox needs Manage and updating it is
 * an administrator's; the server checks every press again.
 */
export function ProjectGroupActions({
  group,
  hidden,
  needsRepair,
  controlPlane,
  administrator,
  repairingProjectIds,
  updatingProjectIds,
  onRepairProject,
  onUpdateProject,
  onNewSession,
  defaultNewSessionProject,
}: {
  group: SessionProjectGroup;
  /** While the projects are being reordered. */
  hidden: boolean;
  /** The row's container state failed, so its sandbox can be repaired. */
  needsRepair: boolean;
  controlPlane: boolean;
  /** The person's role from their profile, `undefined` until it answered. */
  administrator: boolean | undefined;
  repairingProjectIds?: ReadonlySet<string> | undefined;
  updatingProjectIds?: ReadonlySet<string> | undefined;
  onRepairProject?: ((projectId: string) => void) | undefined;
  onUpdateProject: (project: ProjectRecord) => void;
  // Wide layout only: create a session inline for this project (no /new route).
  // Undefined on narrow, where the "+" falls back to navigating to /new.
  onNewSession?: ((project: ProjectRecord) => void) | undefined;
  defaultNewSessionProject?: ProjectRecord | undefined;
}) {
  const { theme } = useUnistyles();
  const access = group.project ? projectAccess(group.project.viewer) : undefined;
  const repairProjectId = needsRepair ? (group.project?.id ?? group.inactiveProjectId) : undefined;
  // A project row that is gone has no rights to read: its repair stays an
  // administrator's, as every route without a project rule.
  const mayRepair = access ? access.manage : administrator !== false;
  const repairing =
    repairProjectId !== undefined && repairingProjectIds?.has(repairProjectId) === true;
  // Undefined unless there is something to report, so the button below is gated on
  // the glyph itself rather than on a separate boolean that has to be kept in
  // agreement with it — and the tone is resolved into the same object, so the JSX
  // has no second `string | undefined` to narrow.
  const indicator = controlPlane ? undefined : sandboxUpdateIndicator(group.project?.sandboxUpdate);
  const updateGlyph = indicator
    ? { ...indicator, color: toneColor(theme.colors, indicator.tone) }
    : undefined;
  const updating =
    group.project !== undefined && updatingProjectIds?.has(group.project.id) === true;
  return (
    <View style={[styles.projectActions, hidden ? styles.projectActionsHidden : null]}>
      {/* Repair is only offered for a live project row whose reconciled state is
        failed. Missing rows may be soft-deleted and cannot use this endpoint. */}
      {repairProjectId && onRepairProject && mayRepair ? (
        <Pressable
          style={[
            styles.projectIconButton,
            styles.projectRepairButton,
            repairing ? styles.projectActionDisabled : null,
          ]}
          accessibilityRole="button"
          accessibilityLabel={`Repair ${group.title}`}
          onPress={() => onRepairProject(repairProjectId)}
          disabled={repairing}
        >
          {repairing ? (
            <ActivityIndicator size="small" color={theme.colors.attention} />
          ) : (
            <Icon name="tool" size={16} color={theme.colors.attention} />
          )}
        </Pressable>
      ) : null}
      {group.project ? (
        <>
          {updateGlyph && access?.administrator === true && administrator !== false ? (
            <Pressable
              style={[
                styles.projectIconButton,
                styles.projectUpdateButton,
                {
                  borderColor: tint(updateGlyph.color, 'border'),
                  backgroundColor: tint(updateGlyph.color, 'fill'),
                },
                updating ? styles.projectActionDisabled : null,
              ]}
              accessibilityRole="button"
              accessibilityLabel={`${updateGlyph.label} for ${group.title}`}
              onPress={() => onUpdateProject(group.project!)}
              disabled={updating}
            >
              {updating ? (
                <ActivityIndicator size="small" color={updateGlyph.color} />
              ) : (
                <Icon name={updateGlyph.icon} size={18} color={updateGlyph.color} />
              )}
            </Pressable>
          ) : null}
          {!controlPlane &&
          group.project.viewerCanCode !== false &&
          group.repo?.owner &&
          group.repo.repo ? (
            <Pressable
              style={styles.projectIconButton}
              accessibilityRole="button"
              accessibilityLabel={`Open ${group.title} on ${providerName(group.repo.host?.provider ?? 'github')}`}
              onPress={() =>
                void Linking.openURL(
                  repositoryWebUrl(
                    { baseUrl: group.repo?.host?.baseUrl ?? 'https://github.com' },
                    group.repo!.owner!,
                    group.repo!.repo!,
                  ),
                ).catch(() => undefined)
              }
            >
              <CodeHostIcon
                provider={group.repo.host?.provider ?? 'github'}
                color={theme.colors.textMuted}
              />
            </Pressable>
          ) : null}
          {!access?.execute ? null : onNewSession ? (
            <Pressable
              style={styles.projectIconButton}
              accessibilityRole="button"
              accessibilityLabel={`Start new session in ${group.title}`}
              onPress={() => onNewSession(group.project!)}
            >
              <Icon name="plus" size={20} color={theme.colors.action} />
            </Pressable>
          ) : (
            <Link
              href={{
                pathname: '/new',
                params: { projectId: group.project.id },
              }}
              accessibilityLabel={`Start new session in ${group.title}`}
              asChild
            >
              <Pressable style={styles.projectIconButton} accessibilityRole="button">
                <Icon name="plus" size={20} color={theme.colors.action} />
              </Pressable>
            </Link>
          )}
          {!controlPlane ? (
            <Link
              href={{ pathname: '/project/[id]/settings', params: { id: group.project.id } }}
              accessibilityLabel={`Open project settings for ${group.title}`}
              asChild
            >
              <Pressable style={styles.projectOpenButton} accessibilityRole="button">
                <Icon name="more-horizontal" size={20} color={theme.colors.textMuted} />
              </Pressable>
            </Link>
          ) : null}
        </>
      ) : group.inactiveProjectId ? null : defaultNewSessionProject &&
        projectAccess(defaultNewSessionProject.viewer).execute ? (
        onNewSession ? (
          <Pressable
            style={styles.projectIconButton}
            accessibilityRole="button"
            accessibilityLabel={`Start new session in ${projectTitle(defaultNewSessionProject)}`}
            onPress={() => onNewSession(defaultNewSessionProject)}
          >
            <Icon name="plus" size={20} color={theme.colors.action} />
          </Pressable>
        ) : (
          <Link
            href={{
              pathname: '/new',
              params: {
                projectId: defaultNewSessionProject.id,
              },
            }}
            accessibilityLabel={`Start new session in ${projectTitle(defaultNewSessionProject)}`}
            asChild
          >
            <Pressable style={styles.projectIconButton} accessibilityRole="button">
              <Icon name="plus" size={20} color={theme.colors.action} />
            </Pressable>
          </Link>
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  projectActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  projectActionsHidden: {
    opacity: 0,
  },
  projectOpenButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.sm,
    backgroundColor: 'transparent',
  },
  projectIconButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.sm,
    backgroundColor: 'transparent',
  },
  projectUpdateButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: tint(theme.colors.action, 'border'),
    backgroundColor: tint(theme.colors.action, 'fill'),
  },
  // Outlined in the same attention tone as the row's status dot, so the broken
  // project and the action that fixes it read as one signal.
  projectRepairButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: tint(theme.colors.attention, 'border'),
    backgroundColor: tint(theme.colors.attention, 'fill'),
  },
  projectActionDisabled: {
    opacity: 0.6,
  },
}));
