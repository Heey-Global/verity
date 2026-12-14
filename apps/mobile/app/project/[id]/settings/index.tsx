// Project settings, top level: where each part of the project's configuration
// lives. Built like the Verity settings index — every row is a destination, and
// the only control on the screen is the one that removes the project.
//
// Project-specific bindings are direct entries; account credentials and MCP
// connection definitions live in Verity settings.
import {
  allowedAgentsSummary,
  codeHostForProject,
  providerName,
  modelDisplayName,
  projectBadge,
  type ProjectDopplerBinding,
  type VerityClient,
} from '@verity/mobile';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsNavRow,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { CodeHostIcon } from '../../../../components/CodeHostIcon';
import { settingsStyles as styles } from '../../../../components/settings/settingsStyles';
import type { StatusPillIntent } from '../../../../components/StatusPill';
import { createVerityClient } from '../../../../lib/client';
import { designLevelLabel } from '../../../../lib/designLevels';
import { useDeleteProject } from '../../../../lib/projectDelete';
import { useNewDesignChoice } from '../../../../lib/homePreferences';
import { projectAccess } from '../../../../lib/projectAccess';
import { MyGitHubRow } from '../../../../components/settings/MyGitHub';
import { useEmergencyStop } from '../../../../components/settings/SecretEmergencyStop';
import { useProjectConnections } from '../../../../lib/useProjectConnections';
import { projectIdParam, useProjectDetail } from '../../../../lib/useProjectDetail';
import { Button, useTextPrompt } from '../../../../components/ui';
import { FIREWALL_ICON } from '../../../../components/network/firewallLeading';

export default function ProjectSettingsIndexScreen() {
  const { id } = useLocalSearchParams<{ id: string | string[] }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0) {
    return (
      <SettingsMessage
        title="Project unavailable"
        subtitle="This project could not be opened. Go back and pick it again."
        screenTitle="Project settings"
      />
    );
  }
  return <ProjectSettingsIndexView client={client} projectId={projectId} />;
}

function ProjectSettingsIndexView({
  client,
  projectId,
}: {
  client: VerityClient;
  projectId: string;
}) {
  const { theme } = useUnistyles();
  const { detail, loading, error, setError, load, onSettingsSaved, onProfileSaved } =
    useProjectDetail(client, projectId);
  const textPrompt = useTextPrompt();
  const description = detail?.settings?.description ?? null;
  const editDescription = () =>
    textPrompt.prompt(
      'Description',
      'One line shown under the project name.',
      (value) => {
        setError(undefined);
        const next = value.trim() === '' ? null : value;
        // Managers change the description through the profile route; the settings
        // route is an administrator's, and the only one a server without the
        // profile (no `viewer` in the detail) has.
        (detail?.viewer === undefined
          ? client.updateProjectSettings(projectId, { description: next }).then(onSettingsSaved)
          : client.updateProjectProfile(projectId, { description: next }).then(onProfileSaved)
        ).catch((caught: unknown) =>
          setError(caught instanceof Error ? caught.message : 'Could not save the description'),
        );
      },
      'plain-text',
      description ?? '',
    );
  // The new design shows project knowledge on the project page instead. Until
  // the stored choice is known the row stays away: appearing late is calmer than
  // showing and then vanishing for a device that has the preview on.
  const newDesign = useNewDesignChoice();
  const {
    available,
    usage,
    dopplerBindings,
    driveFolderNames,
    shareFolders,
    forgeConnections,
    mcpServers,
    secretCount,
    refresh: refreshConnections,
  } = useProjectConnections(client, projectId);
  const [deleting, remove] = useDeleteProject(client, setError);
  // Before the early returns below: a hook. The Safe tells only people with Manage.
  const viewerAccess = projectAccess(detail?.viewer);
  const [stop] = useEmergencyStop(
    client,
    projectId,
    detail !== undefined && (viewerAccess.manage || viewerAccess.administrator),
  );

  if (loading && detail === undefined) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={theme.colors.text} />
      </View>
    );
  }
  if (detail === undefined) {
    return (
      <SettingsMessage
        title="Couldn't load project"
        subtitle={error ?? 'Unknown error'}
        screenTitle="Project settings"
        onRetry={() => {
          load();
          refreshConnections();
        }}
      />
    );
  }

  const { project } = detail;
  // Only what this person may use; the routes check again (ADR 0023 §1).
  const access = projectAccess(detail.viewer);
  const defaultModel = detail.settings?.defaultModel ?? null;
  const badge = projectBadge(project);
  const sandboxIntent: StatusPillIntent = badge.pulsing
    ? 'transient'
    : badge.needsRepair
      ? 'needsSetup'
      : project.state === 'active'
        ? 'ready'
        : 'optional';
  const to = (
    pathname:
      | '/project/[id]/settings/repository'
      | '/project/[id]/settings/sandbox'
      | '/project/[id]/settings/network'
      | '/project/[id]/settings/model'
      | '/project/[id]/settings/design',
  ) => router.push({ pathname, params: { id: projectId } });
  const toService = (section: 'doppler' | 'drive' | 'shares' | 'mcp' | 'matrix' | 'google') =>
    router.push({
      pathname: '/project/[id]/settings/services',
      params: { id: projectId, section },
    });
  // Whether any Connectors row below appears for this person; an administrator
  // always has "Add connection". Keep in step with the rows' own conditions.
  const ownMcpServers = !access.administrator && access.execute ? (mcpServers ?? []) : [];
  const showsConnectors =
    access.administrator ||
    (access.manage &&
      (project.kind === 'github' ||
        project.kind === 'forgejo' ||
        (project.kind === 'local' && (available.github || available.forgejo)))) ||
    (access.code && (project.kind === 'github' || available.doppler || secretCount !== null)) ||
    ownMcpServers.length > 0;

  return (
    <SettingsScaffold
      title="Project settings"
      state={{ error, saving: false }}
      onRetry={() => {
        load();
        refreshConnections();
      }}
    >
      {newDesign !== false ? null : (
        <SettingsGroup title="Knowledge">
          <SettingsListPanel>
            <SettingsNavRow
              icon="book-open"
              title="Project knowledge"
              subtitle="Wiki with decisions, and Sources"
              onPress={() =>
                router.push({ pathname: '/project/[id]/knowledge', params: { id: projectId } })
              }
            />
          </SettingsListPanel>
        </SettingsGroup>
      )}
      {/* Keep the legacy editor when the project page or profile API is unavailable. */}
      {(newDesign === false || detail.viewer === undefined) &&
      detail.viewer?.canManage !== false ? (
        <SettingsGroup title="General">
          <SettingsListPanel>
            <SettingsNavRow
              icon="align-left"
              title="Description"
              subtitle={description ?? 'Shown under the project name'}
              onPress={editDescription}
            />
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      {detail.viewer?.canManage === true ? (
        <SettingsGroup title="Team">
          <SettingsListPanel>
            <SettingsNavRow
              icon="users"
              title="Team"
              subtitle="Members and invitations"
              onPress={() =>
                router.push({ pathname: '/project/[id]/settings/team', params: { id: projectId } })
              }
            />
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      <SettingsGroup title="Context">
        <SettingsListPanel>
          <SettingsNavRow
            icon="file-text"
            title="Instructions"
            subtitle="Project rules outside the code repository"
            onPress={() =>
              router.push({
                pathname: '/project/[id]/settings/context',
                params: { id: projectId, kind: 'instructions' },
              })
            }
          />
          <SettingsNavRow
            icon="book-open"
            title="Memory"
            subtitle="Review and edit project facts"
            onPress={() =>
              router.push({
                pathname: '/project/[id]/settings/context',
                params: { id: projectId, kind: 'memory' },
              })
            }
          />
        </SettingsListPanel>
      </SettingsGroup>
      {/* Google, Matrix, network shares and new connections are set up on the
          administrator's own accounts; a member's turns never reach them. A
          member sees what runs on their own: their GitHub account, Doppler with
          their token, and the MCP servers their turns may call. */}
      {showsConnectors ? (
        <SettingsGroup
          title="Connectors"
          {...(access.administrator
            ? {}
            : { description: 'Google, Matrix and network shares are set up by an administrator.' })}
        >
          <SettingsListPanel>
            {access.manage &&
            project.kind === 'local' &&
            (available.github || available.forgejo) ? (
              <SettingsNavRow
                icon="link"
                title="Connect repository"
                subtitle={
                  available.github && available.forgejo
                    ? 'GitHub or Forgejo'
                    : available.github
                      ? 'GitHub'
                      : 'Forgejo'
                }
                status={{ intent: 'optional', label: 'Not selected' }}
                onPress={() => to('/project/[id]/settings/repository')}
              />
            ) : null}
            {access.manage && (project.kind === 'github' || project.kind === 'forgejo') ? (
              <SettingsNavRow
                icon={{
                  element: <CodeHostIcon provider={project.kind} color={theme.colors.action} />,
                }}
                title={`${providerName(project.kind)} repository`}
                subtitle={[
                  `${project.owner}/${project.repo}`,
                  codeHostForProject(project, forgeConnections)?.host,
                ]
                  .filter((part) => part !== undefined && part !== 'github.com')
                  .join(' · ')}
                status={{ intent: 'ready', label: 'Connected' }}
                onPress={() => to('/project/[id]/settings/repository')}
              />
            ) : null}
            {!access.administrator && access.code && project.kind === 'github' ? (
              <MyGitHubRow client={client} />
            ) : null}
            {/* With Verity's own secret storage, Doppler lives inside Secrets (ADR 0035). */}
            {access.code && secretCount !== null ? (
              <SettingsNavRow
                icon="key"
                title="Secrets"
                subtitle="Keys and tokens your agents can use"
                {...(stop?.stopped
                  ? { status: { intent: 'needsSetup' as const, label: 'Stopped' } }
                  : { value: String(secretCount) })}
                onPress={() =>
                  router.push({
                    pathname: '/project/[id]/settings/secrets',
                    params: { id: projectId, doppler: available.doppler ? '1' : '0' },
                  })
                }
              />
            ) : available.doppler && access.code ? (
              <SettingsNavRow
                icon="key"
                title="Doppler"
                subtitle="Doppler projects and configs this project reads secrets from"
                status={dopplerStatus(dopplerBindings)}
                onPress={() => toService('doppler')}
              />
            ) : null}
            {access.administrator && available.drive ? (
              <SettingsNavRow
                icon="folder"
                title="Google Drive"
                subtitle="Choose the project folders"
                status={{
                  intent: (
                    driveFolderNames
                      ? driveFolderNames.length > 0
                      : detail.settings?.googleDriveFolderId
                  )
                    ? 'ready'
                    : 'optional',
                  label: driveFolderNames
                    ? driveFolderNames.length
                      ? driveFolderNames.join(', ')
                      : 'Not selected'
                    : (detail.settings?.googleDriveFolderName ?? 'Not selected'),
                }}
                onPress={() => toService('drive')}
              />
            ) : null}
            {access.administrator && available.shares ? (
              <SettingsNavRow
                icon="hard-drive"
                title="Network shares"
                subtitle="Folders on a NAS or file server"
                status={(() => {
                  // A stale folder no longer reaches agents; it must not read as ready.
                  const current = (shareFolders ?? []).filter((folder) => !folder.stale);
                  return {
                    intent: current.length ? ('ready' as const) : ('optional' as const),
                    label: current.length
                      ? current.map((folder) => folder.name).join(', ')
                      : 'Not selected',
                  };
                })()}
                onPress={() => toService('shares')}
              />
            ) : null}
            {access.administrator && available.google ? (
              <SettingsNavRow
                icon="link"
                title="Google services"
                subtitle="Gmail, Calendar, and Contacts access"
                status={{
                  intent: usage.google > 0 ? 'ready' : 'optional',
                  label: `${usage.google} enabled`,
                }}
                onPress={() => toService('google')}
              />
            ) : null}
            {access.administrator && available.mcp ? (
              <SettingsNavRow
                icon="tool"
                title="MCP"
                subtitle="Enable connections for this project"
                status={{
                  intent: usage.mcp > 0 ? 'ready' : 'optional',
                  label: `${usage.mcp} enabled`,
                }}
                onPress={() => toService('mcp')}
              />
            ) : null}
            {ownMcpServers.length > 0 ? (
              <SettingsNavRow
                icon="tool"
                title="MCP"
                subtitle="Tools your agents can use here"
                status={{
                  intent: 'ready',
                  label: ownMcpServers.map((server) => server.name).join(', '),
                }}
                onPress={() => toService('mcp')}
              />
            ) : null}
            {access.administrator && available.matrix ? (
              <SettingsNavRow
                icon="link"
                title="Matrix rooms"
                subtitle="Choose rooms for this project"
                status={{
                  intent: usage.matrix > 0 ? 'ready' : 'optional',
                  label: `${usage.matrix} connected`,
                }}
                onPress={() => toService('matrix')}
              />
            ) : null}
            {access.administrator ? (
              <SettingsNavRow
                icon="plus"
                title="Add connection"
                subtitle="Discover services in Connectors"
                onPress={() => router.push('/settings/services')}
              />
            ) : null}
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}

      {access.code && (project.kind === 'github' || project.kind === 'forgejo') ? (
        <SettingsGroup title="Security">
          <SettingsListPanel>
            <SettingsNavRow
              icon="shield"
              title="Vulnerability scan"
              subtitle="Main branch and session findings"
              onPress={() =>
                router.push({
                  pathname: '/project/[id]/vulnerability-scan',
                  params: { id: projectId },
                })
              }
            />
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      {/* Managers start and repair the sandbox; its creator may pause it. */}
      {access.manage || access.remove || project.kind !== 'control_plane' ? (
        <SettingsGroup title="Sandbox">
          <SettingsListPanel>
            {access.manage || access.remove ? (
              <SettingsNavRow
                icon="server"
                title="Sandbox"
                subtitle="Isolated container, updates, rebuild"
                status={{ intent: sandboxIntent, label: badge.label }}
                onPress={() => to('/project/[id]/settings/sandbox')}
              />
            ) : null}
            {/* Whoever reached destinations on the Sandbox page before still reaches them here. */}
            {access.manage || access.remove || project.kind !== 'control_plane' ? (
              <SettingsNavRow
                icon={FIREWALL_ICON}
                title="Network"
                subtitle="Outgoing connections and host approvals"
                onPress={() => to('/project/[id]/settings/network')}
              />
            ) : null}
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}

      {access.execute || access.administrator ? (
        <SettingsGroup title="Defaults">
          <SettingsListPanel>
            {/* The model list answers 403 to someone who may not start sessions. */}
            {access.execute ? (
              <SettingsNavRow
                icon="cpu"
                title="Agents"
                subtitle={
                  access.administrator
                    ? allowedAgentsSummary(detail.settings?.allowedAgents)
                    : 'Your default model'
                }
                value={defaultModel !== null ? modelDisplayName(defaultModel) : 'Automatic'}
                onPress={() => to('/project/[id]/settings/model')}
              />
            ) : null}
            {/* Only an administrator sets the design level; to anyone else the
              row would lead to a setting they cannot change. */}
            {access.administrator ? (
              <SettingsNavRow
                icon="layout"
                title="Design"
                subtitle="Mockups before the agent builds"
                value={designLevelLabel(detail.settings?.designLevel)}
                onPress={() => to('/project/[id]/settings/design')}
              />
            ) : null}
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}

      {access.remove ? (
        <View style={styles.settingsGroup}>
          <View style={styles.selfStart}>
            <Button
              label="Delete project"
              variant="destructive"
              loading={deleting}
              onPress={() => remove(project)}
            />
          </View>
          <Text style={styles.footnote}>
            Removes the project from Verity, stops its secure workspace, and deletes the local clone
            and the project's sessions.
          </Text>
        </View>
      ) : null}
      {textPrompt.dialog}
    </SettingsScaffold>
  );
}

/** The default binding, and how many more there are (ADR 0031). */
function dopplerStatus(bindings: readonly ProjectDopplerBinding[] | null): {
  intent: 'ready' | 'optional';
  label: string;
} {
  const first = bindings?.find((binding) => binding.isDefault) ?? bindings?.[0];
  if (bindings === null || first === undefined)
    return { intent: 'optional', label: 'Not selected' };
  const more = bindings.length - 1;
  return { intent: 'ready', label: more > 0 ? `${first.reference} +${more}` : first.reference };
}
