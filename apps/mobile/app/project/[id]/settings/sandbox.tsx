// Sandbox — the project's runtime: run state + one state-driven lifecycle
// action, plus a slim update affordance when the sandbox image has one. No raw
// container/Docker jargon; destructive removal lives on the settings index, not
// here. The project counterpart of the Verity apply-settings banner.
import {
  VerityApiError,
  PROJECT_IMAGE_REBUILDING_WARNING,
  networkProtectionUnreachable,
  projectBadge,
  projectDisplayName,
  REBUILDING_PROJECT_BADGE,
  sandboxNotice,
  sandboxWarningKind,
  sandboxUpdateLastFailure,
  sandboxUpdateProgress,
  sandboxUpdateSummary,
  updateActionLabel,
  updateConfirmation,
  updatePresentation,
  usesDevcontainerImage,
  type ProjectEgressPolicy,
  type ProjectRecord,
  type VerityClient,
} from '@verity/mobile';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
  SandboxCard,
  type SandboxCardAction,
  type SandboxCardNotice,
} from '../../../../components/settings/SandboxCard';
import { SettingsMessage, SettingsScaffold } from '../../../../components/settings/SettingsChrome';
import { settingsStyles as styles } from '../../../../components/settings/settingsStyles';
import { createVerityClient } from '../../../../lib/client';
import { localNetworkProblemText } from '../../../../lib/localNetworkProblem';
import { projectAccess, type ProjectAccess } from '../../../../lib/projectAccess';
import { repairProject } from '../../../../lib/projectRepair';
import { toolkitDriftNotice } from '../../../../lib/projectSetup';
import { projectIdParam, useProjectDetail } from '../../../../lib/useProjectDetail';
import { RunningNow } from '../../../../components/settings/RunningNow';
import { useConfirm } from '../../../../components/ui';
import type { StatusIntent } from '../../../../components/ui/Status';

export default function ProjectSandboxScreen() {
  const { id } = useLocalSearchParams<{ id: string | string[] }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0) {
    return (
      <SettingsMessage
        title="Project unavailable"
        subtitle="This project could not be opened. Go back and pick it again."
        screenTitle="Sandbox"
      />
    );
  }
  return <ProjectSandboxView client={client} projectId={projectId} />;
}

function ProjectSandboxView({ client, projectId }: { client: VerityClient; projectId: string }) {
  const { theme } = useUnistyles();
  const { detail, loading, error, load, onProjectUpdated } = useProjectDetail(client, projectId);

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
        screenTitle="Sandbox"
        onRetry={() => load()}
      />
    );
  }
  return (
    <SettingsScaffold
      title="Sandbox"
      detail
      state={{ error, saving: false }}
      onRetry={() => load()}
    >
      <SandboxSection
        client={client}
        project={detail.project}
        access={projectAccess(detail.viewer)}
        onUpdated={onProjectUpdated}
        onReload={() => void load(true)}
      />
    </SettingsScaffold>
  );
}

function sandboxRefLabel(
  ref: string | null | undefined,
  version?: string | null,
  revision?: string | null,
): string | null {
  const normalizedVersion = normalizeImageVersion(version);
  const shortRevision = shortSha(revision);
  if (normalizedVersion && shortRevision) return `${normalizedVersion} · ${shortRevision}`;
  if (normalizedVersion) return normalizedVersion;
  if (shortRevision) return shortRevision;
  if (!ref) return null;
  if (ref.includes('/dev-base')) return 'Legacy base';
  const tag = ref.match(/:([0-9]+(?:\.[0-9]+){1,3}(?:[-.][A-Za-z0-9]+)*)$/)?.[1];
  if (tag !== undefined) return `v${tag}`;
  const digest = shortDigest(ref);
  if (digest) return digest;
  if (ref.endsWith(':latest')) return 'Unpinned sandbox';
  return ref;
}

function normalizeImageVersion(version: string | null | undefined): string | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (trimmed.length === 0) return null;
  return trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
}

function shortSha(revision: string | null | undefined): string | null {
  if (!revision) return null;
  const trimmed = revision.trim();
  return /^[0-9a-f]{7,}$/i.test(trimmed) ? trimmed.slice(0, 7) : trimmed || null;
}

function shortDigest(ref: string): string | null {
  const match = ref.match(/(?:@|^)sha256:([0-9a-f]{12,})/i);
  return match ? `sha256:${match[1].slice(0, 12)}` : null;
}

function SandboxSection({
  client,
  project,
  access,
  onUpdated,
  onReload,
}: {
  client: VerityClient;
  project: ProjectRecord;
  /** Start and Repair need manage, Pause the creator or an administrator, and
   *  Update and Rebuild, which run through Verity Control, an administrator. */
  access: ProjectAccess;
  onUpdated: (project: ProjectRecord) => void;
  onReload: () => void;
}) {
  const [confirm, confirmSheet] = useConfirm();
  const [working, setWorking] = useState<'start' | 'pause' | 'update' | 'rebuild' | undefined>(
    undefined,
  );
  const [error, setError] = useState<string | undefined>(undefined);
  // A long action that outlived its request is progress, not a failure.
  const [progress, setProgress] = useState<string | undefined>(undefined);
  const recoveryGeneration = useRef(0);
  const awaitingDurableCompletion = useRef(false);
  // Whether the server understands `forceRebuild`. Asked once when the panel
  // mounts — the answer only changes when the server is redeployed, and a stale
  // `false` costs a hidden button rather than a rebuild that silently did
  // nothing (see `healthSchema.imageRebuildSupported`).
  const [rebuildSupported, setRebuildSupported] = useState(false);
  const [interruptionSupported, setInterruptionSupported] = useState(false);
  /** The policy while it says the local network is open. */
  const [localNetworkOpen, setLocalNetworkOpen] = useState<ProjectEgressPolicy>();
  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => client.getProjectEgress(project.id, true))
      .then((policy) => {
        // Network protection closes the local network on its own, without this block.
        if (active)
          setLocalNetworkOpen(
            policy.localNetwork === 'open' && policy.sandboxProtection !== 'protected'
              ? policy
              : undefined,
          );
      })
      // Unknown is not a warning: an older server or a read-only member has no status.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, project.id]);

  useEffect(() => {
    let active = true;
    void client
      .getHealth()
      .then((health) => {
        if (active) {
          setRebuildSupported(health.imageRebuildSupported === true);
          setInterruptionSupported(health.sandboxServiceInterruptionSupported === true);
        }
      })
      .catch(() => {
        if (active) setRebuildSupported(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(
    () => () => {
      recoveryGeneration.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (
      awaitingDurableCompletion.current &&
      project.state !== 'cloning' &&
      project.state !== 'container_starting' &&
      project.provisionWarning !== PROJECT_IMAGE_REBUILDING_WARNING
    ) {
      awaitingDurableCompletion.current = false;
      setProgress(undefined);
      setWorking(undefined);
    }
  }, [project.provisionWarning, project.state]);

  const stopped = project.state === 'absent';
  const failed = project.state === 'failed';
  const starting = project.state === 'container_starting';
  const update = project.sandboxUpdate;
  const flow = update?.lifecycle;
  const hasFlow = flow !== undefined;
  const wakeFailure =
    failed || project.lifecycleState === 'sleeping' ? update?.wakeFailure : undefined;
  const retryWake = !!wakeFailure && project.lifecycleState === 'sleeping';
  const running = project.state === 'active' && !retryWake;
  const live = flow && ['queued', 'building', 'switching'].includes(flow.phase) ? flow : undefined;
  const interrupt =
    live?.phase === 'queued'
      ? 'You’ll lose your place in the update queue. '
      : live
        ? 'This stops the current build. '
        : '';
  const checking = flow?.check?.state === 'checking';
  const affected = flow?.names?.length ? 'Affected activity: ' + flow.names.join(', ') + '. ' : '';
  const canOverride =
    !!live && (working === undefined || working === 'update' || working === 'rebuild');
  // Broadcast progress cannot carry a viewer's activity confirmation.
  const needsConfirmation =
    !!flow && !flow.confirmation && (access.administrator || (access.remove && !!live));
  const reviewActivity = useCallback(() => {
    if (!needsConfirmation) return true;
    onReload();
    Alert.alert('Checking project activity', 'Review the refreshed sandbox before confirming.');
    return false;
  }, [needsConfirmation, onReload]);
  const reloadRef = useRef(onReload);
  useEffect(() => {
    reloadRef.current = onReload;
  }, [onReload]);
  useEffect(() => {
    if (needsConfirmation) reloadRef.current();
  }, [needsConfirmation, flow?.revision]);
  useEffect(() => {
    if (
      !live &&
      working !== 'update' &&
      working !== 'rebuild' &&
      flow?.phase !== 'waiting' &&
      flow?.phase !== 'scheduled'
    )
      return;
    const timer = setInterval(
      () => reloadRef.current(),
      live || working || checking ? 5000 : 30000,
    );
    return () => clearInterval(timer);
  }, [live?.phase, working, flow?.phase, checking]);
  // Null exactly when there is no pending update, so it gates the update row as
  // well as labelling it — one source of truth instead of a boolean that has to
  // stay in agreement with the summary next to it.
  const updateSummary = sandboxUpdateSummary(update);
  const updateFailure = sandboxUpdateLastFailure(update);
  // Only where the summary itself is the progress: a blocked or stuck update
  // names its own situation, and a sentence about the queue would contradict it.
  const progressDetail =
    updateSummary !== null && sandboxUpdateProgress(update)?.title === updateSummary
      ? flow
        ? updatePresentation(flow, undefined, running)?.detail
        : sandboxUpdateProgress(update)?.detail
      : undefined;
  const driftNotice = toolkitDriftNotice(project);

  // Same descriptor the overview dot uses, so both surfaces name the container
  // state identically — and so the pill never leaks a raw state id like
  // `container_starting`, which it did for every transitional state.
  const badge = projectBadge(project);
  const rebuilding =
    working === 'rebuild' ||
    (project.provisionWarning != null &&
      project.provisionWarning === PROJECT_IMAGE_REBUILDING_WARNING);
  // `working === 'rebuild'` is optimistic local state the badge cannot see, so it
  // borrows the badge's own rebuild wording rather than keeping a third copy of
  // it — this pill used to say "Rebuilding…" next to an overview row saying
  // "Rebuilding secure workspace…" about the same container.
  const statusLabel = rebuilding
    ? REBUILDING_PROJECT_BADGE.label
    : retryWake
      ? 'Stopped'
      : badge.label;
  // `pulsing` is the badge's own "Verity is working on this", and a transient
  // pill is how this screen says it. Without it a running project mid-update read
  // as a settled green "ready" while its label said it was updating.
  const statusIntent: StatusIntent =
    rebuilding || badge.pulsing
      ? 'transient'
      : running
        ? 'ready'
        : badge.needsRepair || retryWake
          ? 'needsSetup'
          : 'unknown';

  // Start / Repair: (re)provision the sandbox. Preserves the sealed-secret
  // redirect and the server-warning confirmation from the old Reprovision path.
  const start = useCallback(() => {
    if (working !== undefined) return;
    setWorking('start');
    setError(undefined);
    if (retryWake) {
      void client
        .wakeProject(project.id)
        .then(onUpdated)
        .catch((caught) => {
          if (caught instanceof VerityApiError && networkProtectionUnreachable(caught.message))
            return setError(caught.message);
          setError('Couldn’t confirm the sandbox started. Check its status before trying again.');
          onReload();
        })
        .finally(() => setWorking(undefined));
      return;
    }
    void repairProject({
      client,
      projectId: project.id,
      returnTo: `/project/${project.id}/settings/sandbox`,
      onUpdated,
      onError: setError,
    }).finally(() => setWorking(undefined));
  }, [client, onUpdated, onReload, project.id, retryWake, working]);

  // Pause: stop and remove the sandbox but keep the local clone for next start.
  const pause = useCallback(() => {
    if ((working !== undefined && !canOverride) || !reviewActivity()) return;
    confirm({
      title: live ? 'Pause sandbox?' : 'Pause project?',
      message:
        interrupt +
        affected +
        'This stops the project sandbox. Your local files stay, so you can start it again anytime.',
      confirmLabel: 'Pause sandbox',
      onConfirm: () => {
        recoveryGeneration.current++;
        setWorking('pause');
        setError(undefined);
        void client
          .deprovisionProject(project.id, {
            purge: false,
            ...(live
              ? {
                  overrideAttempt: live.attemptId,
                  ...(live.confirmation ? { confirmation: live.confirmation } : {}),
                }
              : {}),
          })
          .then(onUpdated)
          .catch((caught) => {
            setError(caught instanceof VerityApiError ? caught.message : 'Could not pause project');
          })
          .finally(() => setWorking(undefined));
      },
    });
  }, [
    reviewActivity,
    affected,
    interrupt,
    live,
    canOverride,
    client,
    confirm,
    onUpdated,
    project.id,
    working,
  ]);

  // Both container-replacing actions run the same request and differ only in
  // whether the image is rebuilt, so they share one driver — including the
  // dropped-request recovery, which a rebuild needs MORE than an update does:
  // a `--no-cache` build is minutes long and the more likely of the two to
  // outlive the request that started it.
  const recreate = useCallback(
    (
      forceRebuild: boolean,
      failureMessage: string,
      interruptServices = false,
      cancelTurns = false,
    ) => {
      const generation = ++recoveryGeneration.current;
      let keepWorkingAfterRecovery = false;
      setWorking(forceRebuild ? 'rebuild' : 'update');
      setError(undefined);
      setProgress(undefined);
      void client
        .recreateProjectContainer(project.id, {
          confirmWarnings: true,
          forceRebuild,
          interruptServices,
          cancelTurns,
          waitForActivity: true,
          ...(flow?.confirmation ? { confirmation: flow.confirmation } : {}),
          ...(forceRebuild && live ? { overrideAttempt: live.attemptId } : {}),
        })
        .then(() => {
          if (recoveryGeneration.current === generation) onReload();
        })
        .catch(async (caught) => {
          // Something started or stopped since the page was read. That is no failure:
          // the refreshed page names it and offers the action that fits.
          if (
            caught instanceof VerityApiError &&
            (caught.code === 'update_changed' || caught.code === 'project_active') &&
            hasFlow
          ) {
            if (recoveryGeneration.current === generation) {
              onReload();
              Alert.alert(
                'Project activity changed',
                'Review what is running now, then choose again.',
              );
            }
            return;
          }
          if (!(caught instanceof VerityApiError)) {
            try {
              // A cacheless build can outlive the HTTP request. Keep the action
              // disabled while the server still reports its transitional state,
              // then surface the actual completed/failed project record.
              let sawTransitionalState = false;
              const recoveryAttempts = forceRebuild ? 450 : 150;
              for (let attempt = 0; attempt < recoveryAttempts; attempt += 1) {
                if (recoveryGeneration.current !== generation) return;
                const next = await client.getProject(project.id);
                onUpdated(next.project);
                const transitional =
                  next.project.state === 'cloning' ||
                  next.project.state === 'container_starting' ||
                  next.project.provisionWarning === PROJECT_IMAGE_REBUILDING_WARNING;
                if (transitional) sawTransitionalState = true;
                const terminalChanged =
                  (next.project.stateChangedAt !== undefined &&
                    next.project.stateChangedAt !== project.stateChangedAt) ||
                  next.project.provisionError !== project.provisionError ||
                  next.project.provisionWarning !== project.provisionWarning;
                if ((sawTransitionalState || terminalChanged) && !transitional) {
                  if (next.project.provisionWarning !== project.provisionWarning) {
                    setError(next.project.provisionWarning ?? failureMessage);
                  } else if (next.project.provisionError) {
                    setError(next.project.provisionError);
                  }
                  onReload();
                  return;
                }
                // A request that never reached the server leaves the original
                // terminal state untouched. Do not turn that into a false
                // success; allow a short window for the server's state write,
                // then surface the original transport error.
                if (!sawTransitionalState && attempt >= (forceRebuild ? 449 : 59)) break;
                await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
              }
              if (!sawTransitionalState) throw new Error('request did not reach the server');
              awaitingDurableCompletion.current = true;
              keepWorkingAfterRecovery = true;
              setProgress(
                `${forceRebuild ? 'Rebuild' : 'Update'} is still running. Status updates will continue automatically.`,
              );
              return;
            } catch {
              // Fall through to the visible error below only when the recheck
              // also fails; a dropped long-running request can still complete
              // server-side.
            }
          }
          if (recoveryGeneration.current === generation) {
            setError(caught instanceof VerityApiError ? caught.message : failureMessage);
          }
        })
        .finally(() => {
          if (recoveryGeneration.current === generation && !keepWorkingAfterRecovery) {
            setWorking(undefined);
          }
        });
    },
    [
      client,
      flow?.confirmation,
      hasFlow,
      live,
      onReload,
      onUpdated,
      project.id,
      project.provisionError,
      project.provisionWarning,
      project.stateChangedAt,
    ],
  );

  const runUpdate = useCallback(() => {
    if (!updateSummary || working !== undefined || live) return;
    if (flow?.primaryAction === 'storage') {
      confirm({
        title: 'Manage storage',
        message: 'Remove unused build data on the server? Active workspaces stay in place.',
        confirmLabel: 'Free space',
        onConfirm: () => {
          setWorking('update');
          void client
            .reclaimStorage()
            .then((result) => {
              if (!result.supported || result.state === 'failed')
                setError(
                  'Automatic cleanup is unavailable. Free space on the server and try again.',
                );
              else {
                setProgress(
                  result.state === 'running'
                    ? 'Storage cleanup is running.'
                    : 'Storage cleanup finished.',
                );
                onReload();
              }
            })
            .catch(() => setError('Storage cleanup could not start.'))
            .finally(() => setWorking(undefined));
        },
      });
      return;
    }
    if (flow?.primaryAction === 'diagnostics' || flow?.primaryAction === 'services') {
      Alert.alert(
        'Update details',
        flow.primaryAction === 'services'
          ? 'Check the project’s dev servers and restart any stopped service.'
          : 'The previous operation still owns the sandbox. Check the server logs before retrying.',
      );
      return;
    }

    if (update?.turnBlocked && !interruptionSupported) {
      Alert.alert(
        'Update waiting',
        'This server does not support updating during activity. Wait for activity to end or update your server.',
      );
      return;
    }
    if (!reviewActivity()) return;
    const cancelTurns = (flow?.blockers ?? update?.blockedBy)?.includes('turn') === true;
    if (flow && cancelTurns && !flow.confirmation) {
      onReload();
      return;
    }
    if (flow) {
      confirm({
        ...updateConfirmation(flow),
        destructive: flow.primaryAction === 'stop' || cancelTurns,
        onConfirm: () =>
          void recreate(false, 'Could not update project', interruptionSupported, cancelTurns),
      });
      return;
    }
    confirm({
      title: cancelTurns ? 'Stop turn and update now?' : 'Update sandbox now?',
      message: cancelTurns
        ? 'This cancels the running turns in this project. Their current responses may be incomplete. Dev servers and previews will also be briefly interrupted. Dev servers restart automatically; share URLs and PINs stay the same. Verity checks recovery after the update.'
        : 'Dev servers and previews will be briefly interrupted. Dev servers restart automatically; share URLs and PINs stay the same. Verity checks that services recover after the update.',
      confirmLabel: cancelTurns ? 'Stop turn and update' : 'Update now',
      destructive: cancelTurns,
      onConfirm: () =>
        void recreate(false, 'Could not update project', interruptionSupported, cancelTurns),
    });
  }, [
    reviewActivity,
    client,
    flow,
    live,
    onReload,
    confirm,
    interruptionSupported,
    recreate,
    update,
    updateSummary,
    working,
  ]);

  // Rebuild image: the escape hatch for a devcontainer change the image cache
  // cannot see. Verity caches the built image under a content hash over the
  // `.devcontainer/` directory, so a change to a Dockerfile or build context
  // OUTSIDE it — or to anything a build step fetches at build time — leaves the
  // hash, and therefore the cached image, exactly as it was. Update and Repair
  // both reuse it; this discards it.
  const rebuild = useCallback(() => {
    if ((working !== undefined && !canOverride) || !reviewActivity()) return;
    confirm({
      title: live ? 'Start a fresh build?' : 'Rebuild image?',
      message:
        interrupt +
        affected +
        (flow ? 'Running turns will stop and previews may briefly go offline. ' : '') +
        "This rebuilds the sandbox image from the repository's .devcontainer configuration without the build cache, then recreates the sandbox. It can take several minutes.",
      confirmLabel: 'Rebuild',
      onConfirm: () =>
        void recreate(
          true,
          'Could not rebuild project image',
          !!flow && interruptionSupported,
          !!flow?.confirmation && interruptionSupported && flow.blockers.includes('turn'),
        ),
    });
  }, [
    reviewActivity,
    affected,
    interrupt,
    flow,
    interruptionSupported,
    canOverride,
    live,
    confirm,
    recreate,
    working,
  ]);

  // Only a project on a BUILT image has a build to redo, and the server rejects
  // a recreate for a paused or mid-provision project — so the button is absent
  // rather than present-and-failing in those states.
  //
  // `imageRef` names the image of the last SUCCESSFUL provision and is left
  // untouched when one fails, so a project that built once and now fails — the
  // canonical reason to want `--no-cache` — still shows the action. A project
  // that has never provisioned successfully has no `imageRef` and no cached
  // derived image either, so its ordinary Repair already rebuilds.
  const canRebuild =
    access.administrator &&
    rebuildSupported &&
    usesDevcontainerImage(project.imageRef) &&
    (running || failed || !!live);

  // One primary action, chosen by run state. Unknown/transient states disable it.
  const primary =
    running || live
      ? {
          label: 'Pause',
          run: pause,
          busy: working === 'pause',
          enabled: true,
          allowed: access.remove,
        }
      : failed || starting
        ? {
            label: 'Repair',
            run: start,
            busy: working === 'start',
            enabled: true,
            allowed: access.manage,
          }
        : {
            label: 'Start',
            run: start,
            busy: working === 'start',
            enabled: stopped || retryWake,
            allowed: retryWake ? access.execute : access.manage,
          };

  // The one failure that is neither the sandbox's nor repaired from here: the card names
  // the firewall and offers only the retry, which checks the service again.
  const firewallDown =
    !running &&
    !live &&
    !starting &&
    (networkProtectionUnreachable(error) ||
      (failed && networkProtectionUnreachable(project.provisionError)));

  // One line per problem; the server's own message stays behind it. A local
  // failure that only repeats the server's warning is not listed twice.
  const notices: SandboxCardNotice[] = [];
  // A failed sandbox always says so and what answers it, with or without a
  // message from the server.
  if (firewallDown) {
    // Said by the card itself.
  } else if (wakeFailure && !live) {
    const reference = wakeFailure.reference;
    const support = reference
      ? ` If it still fails, share this reference with support.\n\n${reference}`
      : '';
    notices.push({
      notice: {
        kind: 'start',
        title: 'Sandbox couldn’t start',
        reason: 'Network protection unavailable',
        summary: `Verity couldn’t apply network protection, so ${projectDisplayName(project)} couldn’t start. Try again in a moment.${support}`,
        detail: 'Network protection failed during startup.' + (reference ? `\n${reference}` : ''),
      },
      retry: primary.allowed && working === undefined ? start : undefined,
    });
  } else if (failed && !live && flow?.phase !== 'failed')
    notices.push({
      notice: sandboxNotice(
        'start',
        project.provisionError ??
          'The last provisioning attempt failed. Repair rebuilds the workspace.',
      ),
      retry: access.manage ? start : undefined,
    });
  const warning =
    project.provisionWarning && project.provisionWarning !== PROJECT_IMAGE_REBUILDING_WARNING
      ? project.provisionWarning
      : undefined;
  if (warning) {
    const kind = sandboxWarningKind(warning);
    notices.push({
      notice: sandboxNotice(kind, warning, { running }),
      retry: kind === 'rebuild' && canRebuild ? rebuild : undefined,
    });
  }
  // `updateFailure` decides whether the failure is still worth showing; the
  // notice is built from the failure's own time and message.
  const lastFailure = updateFailure ? update?.lastRepairFailure : undefined;
  if (lastFailure && flow?.phase !== 'failed')
    notices.push({
      notice: sandboxNotice(
        update?.selfRepair === 'stalled' ? 'update' : 'updateRetry',
        lastFailure.message,
        { running, occurredAt: new Date(lastFailure.at) },
      ),
    });
  if (error && !firewallDown && error !== warning && error !== project.provisionError)
    notices.push({ notice: sandboxNotice('action', error, { running }) });
  if (localNetworkOpen) {
    const problem = localNetworkProblemText(localNetworkOpen.localNetworkProblem);
    notices.push({
      notice: {
        ...sandboxNotice('localNetwork', problem.cause),
        summary: `${problem.cause} Until it works, agents can reach devices on your local network without asking. ${problem.action} Verity keeps trying.`,
      },
    });
  }
  if (driftNotice) notices.push({ notice: sandboxNotice('verification', driftNotice) });

  const versions = [
    sandboxRefLabel(update?.current, update?.currentVersion, update?.currentRevision),
    sandboxRefLabel(update?.target, update?.targetVersion, update?.targetRevision),
  ].filter((label): label is string => label !== null);
  const currentVersion =
    sandboxRefLabel(
      update?.current ?? project.imageRef,
      update?.currentVersion,
      update?.currentRevision,
    ) ?? undefined;
  const canUpdate =
    access.administrator &&
    (flow
      ? updateActionLabel(flow) !== undefined
      : update?.state === 'available' || update?.selfRepair === 'stalled');
  const cancelsTurn = interruptionSupported && update?.blockedBy.includes('turn') === true;

  // The switch cannot be interrupted safely, so nothing offers to.
  const switching = live?.phase === 'switching';
  const actions: SandboxCardAction[] = [];
  if (primary.allowed)
    actions.push({
      label: firewallDown ? 'Try again' : primary.label,
      icon: firewallDown
        ? 'refresh-cw'
        : primary.label === 'Pause'
          ? 'pause'
          : primary.label === 'Repair'
            ? 'tool'
            : 'play',
      accessibilityLabel: firewallDown ? 'Try again' : `${primary.label} project`,
      primary: firewallDown || primary.label === 'Repair',
      loading: primary.busy,
      disabled:
        switching || !primary.enabled || (!canOverride && working !== undefined && !primary.busy),
      onPress: primary.run,
    });
  if (canRebuild && !firewallDown)
    actions.push({
      label: 'Rebuild',
      icon: 'refresh-cw',
      accessibilityLabel: 'Rebuild project image',
      loading: working === 'rebuild' && !canOverride,
      // Also a rebuild another device started: the server would only refuse it.
      disabled: switching || (!canOverride && (working !== undefined || rebuilding)),
      onPress: rebuild,
    });

  return (
    <>
      <SandboxCard
        status={{
          intent: statusIntent,
          label: statusLabel,
        }}
        needsRepair={statusIntent === 'needsSetup'}
        localNetworkOpen={localNetworkOpen !== undefined}
        firewallDown={
          firewallDown
            ? {
                onOpen: access.administrator
                  ? () => router.push('/settings/network-protection' as Href)
                  : undefined,
              }
            : undefined
        }
        notices={notices}
        update={
          updateSummary && !firewallDown
            ? {
                title: updateSummary,
                diagnostics:
                  flow?.phase === 'failed'
                    ? [
                        versions.join(' → '),
                        new Date(lastFailure?.at ?? flow.phaseSince).toLocaleString(),
                        // Internal identifiers help nobody here.
                        lastFailure?.message.replace(
                          /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu,
                          'this project',
                        ),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : flow?.check
                      ? [
                          flow.check.attempt === undefined
                            ? undefined
                            : `Check ${String(flow.check.attempt)}`,
                          `Checking since ${new Date(flow.check.since).toLocaleTimeString()}`,
                          'The sandbox was not replaced',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : undefined,
                detail:
                  [
                    progressDetail,
                    flow && update?.category === 'security' ? 'Security update' : undefined,
                    flow ? undefined : versions.join(' → '),
                  ]
                    .filter(Boolean)
                    .join('\n\n') || undefined,
                action: canUpdate
                  ? {
                      label: flow
                        ? updateActionLabel(flow)!
                        : cancelsTurn
                          ? 'Stop turn and update now'
                          : 'Update',
                      // The long label gets its own row instead of squeezing the text.
                      below: !!flow || cancelsTurn,
                      loading: working === 'update',
                      disabled: working !== undefined || checking,
                      // A rebuild that did not happen is retried as one, without the cache.
                      onPress:
                        flow?.request === 'rebuild' && flow.primaryAction === 'retry'
                          ? rebuild
                          : runUpdate,
                    }
                  : undefined,
              }
            : undefined
        }
        actions={actions}
        progress={
          progress ??
          (live?.phase === 'switching'
            ? 'Pause and Rebuild are available again after the switch.'
            : live
              ? 'Pause or Rebuild replaces this update after you confirm.'
              : undefined)
        }
        version={
          currentVersion
            ? `Version ${currentVersion}${update?.state === 'current' ? ' · up to date' : ''}`
            : undefined
        }
      />
      {flow?.phase === 'waiting' && flow.activity?.length ? (
        <RunningNow activity={flow.activity} />
      ) : null}
      {confirmSheet}
    </>
  );
}
