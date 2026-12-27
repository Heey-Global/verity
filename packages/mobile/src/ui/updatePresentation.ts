import type { SandboxUpdate } from '../api.js';

export type UpdateFlow = NonNullable<SandboxUpdate['lifecycle']>;

const causes: Record<string, string> = {
  overtaken: 'Another update or new activity in the project came first, so it did not start.',
  storage: 'The server doesn’t have enough free space to build the new version.',
  build: 'The new version couldn’t be built.',
  recovery: 'A service did not restart after the update.',
  unavailable: 'The sandbox service is temporarily unavailable.',
  stalled: 'The previous operation did not finish in time.',
};

const quoted = (names: readonly string[]): string => {
  const shown = names.slice(0, 3).map((name) => `“${name}”`);
  const more = names.length - shown.length;
  if (more > 0) shown.push(`${String(more)} more`);
  return shown.length < 2
    ? (shown[0] ?? '')
    : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)!}`;
};
const named = (flow: UpdateFlow, kind: 'session' | 'dev_server') =>
  (flow.activity ?? []).filter((entry) => entry.kind === kind);

/** What the update waits for, in the reader's words. Names come only with the
 *  project page; a list or a live event says what kind of thing it is. */
export function updateWaitsFor(flow: UpdateFlow): string {
  const sessions = named(flow, 'session').filter((entry) => entry.name !== 'another session');
  const servers = named(flow, 'dev_server');
  if (flow.blockers.includes('turn')) {
    if (sessions.length) return quoted(sessions.map((entry) => entry.name));
    // Servers from before `activity` sent names alone, sessions first.
    const first = flow.activity ? undefined : flow.names?.[0];
    return first && first !== 'another session' && first !== 'other project activity'
      ? `“${first}”`
      : 'another session';
  }
  if (flow.blockers.includes('dev_server')) {
    const names = servers.length ? servers.map((entry) => entry.name) : (flow.names ?? []);
    return names.length && names[0] !== 'other project activity' ? quoted(names) : 'a dev server';
  }
  return flow.blockers.includes('preview') ? 'a shared preview' : 'project activity';
}

function waitingDetail(flow: UpdateFlow): string {
  const servers = named(flow, 'dev_server').length;
  if (flow.blockers.includes('turn'))
    return `An agent is working in this project${
      servers === 0
        ? ''
        : servers === 1
          ? ' and a dev server is running'
          : ` and ${String(servers)} dev servers are running`
    }. The update never interrupts a session on its own.`;
  const what = flow.blockers.includes('dev_server')
    ? servers === 1
      ? 'this dev server'
      : 'these dev servers'
    : 'its preview';
  return flow.schedule === 'tonight'
    ? `The update starts tonight between 03:00 and 05:00 server time and restarts ${what}.`
    : 'The update starts automatically when the project is idle.';
}

export function updatePresentation(flow: UpdateFlow, now = Date.now(), running = false) {
  const { phase, queue, build, targetVersion } = flow;
  const minutes = Math.floor(Math.max(0, now - flow.phaseSince) / 60000);
  const elapsed = minutes ? String(minutes) + ' min elapsed' : 'Just started';
  const eta = updateTimeLeft(flow);
  const rebuild = flow.request === 'rebuild';
  const what = rebuild ? 'rebuild' : 'update';
  switch (phase) {
    case 'scheduled':
      return {
        title: 'Update scheduled',
        detail:
          flow.schedule === 'tonight'
            ? 'Tonight between 03:00 and 05:00 server time.'
            : 'Verity updates as soon as nothing is running in this project.',
      };
    case 'waiting':
      if (flow.check)
        return flow.check.state === 'timed_out'
          ? {
              title: 'Couldn’t confirm project activity',
              detail: `Verity checked for 10 minutes and did not start the ${what}.${running ? ' Your sandbox keeps running as before.' : ''}`,
            }
          : {
              title: 'Waiting for activity check…',
              detail: `Verity is making sure nothing is running. The ${what} then starts on its own${running ? ', and your sandbox keeps running until then' : ''}.`,
            };
      return { title: 'Waiting for ' + updateWaitsFor(flow), detail: waitingDetail(flow) };
    case 'queued': {
      const ahead = queue ? queue.position - 1 : undefined;
      return {
        title: queue
          ? 'Queued · ' + String(queue.position) + ' of ' + String(queue.total)
          : 'Queued',
        detail:
          ahead === undefined || ahead < 1
            ? 'The build starts automatically when a slot is free. You can keep working.'
            : ahead === 1
              ? 'One build is ahead of yours. You can keep working.'
              : `${String(ahead)} builds are ahead of yours. You can keep working.`,
      };
    }
    case 'building':
      return {
        title: 'Building new version',
        detail:
          [build?.step, elapsed, eta].filter(Boolean).join(' · ') +
          '. You can keep working in the current version.',
      };
    case 'switching':
      return {
        title: 'Switching to new version',
        detail:
          'The sandbox is restarting. This usually takes about a minute. Your dev servers restart afterwards.',
      };
    case 'updated': {
      const servers = named(flow, 'dev_server');
      return {
        title: targetVersion ? 'Updated to v' + targetVersion.replace(/^v/, '') : 'Updated',
        detail: servers.length
          ? `${quoted(servers.map((entry) => entry.name))} ${servers.length === 1 ? 'is' : 'are'} running again.${
              servers.some((entry) => entry.previews?.length) ? ' Preview links are unchanged.' : ''
            }`
          : 'The sandbox is ready.',
      };
    }
    case 'failed':
      return {
        title:
          flow.reasonCode === 'recovery'
            ? 'Update recovery failed'
            : rebuild
              ? 'Rebuild failed'
              : 'Update failed',
        detail:
          (causes[flow.reasonCode ?? ''] ?? `Verity couldn’t complete the ${what}.`) +
          // A failed build leaves the old sandbox in place; say so only when it runs.
          (running && flow.reasonCode !== 'recovery' ? ' Your current sandbox keeps running.' : ''),
      };
    default:
      return null;
  }
}

/** `about 4 min left`, only when the Server has a measured estimate. */
export function updateTimeLeft(flow: UpdateFlow): string | undefined {
  const seconds = flow.build?.estimatedRemainingSeconds;
  return seconds ? 'about ' + String(Math.ceil(seconds / 60)) + ' min left' : undefined;
}

/** The label of the one action this state offers, or nothing to do. */
export function updateActionLabel(flow: UpdateFlow): string | undefined {
  if (flow.check?.state === 'checking') return 'Checking…';
  switch (flow.primaryAction) {
    case undefined:
      return undefined;
    case 'stop':
      return flow.blockers.includes('turn')
        ? 'Stop & update now'
        : flow.blockers.includes('dev_server')
          ? 'Update now & restart dev servers'
          : 'Update now';
    case 'storage':
      return 'Free space';
    case 'diagnostics':
      return 'View diagnostics';
    case 'services':
      return 'Check services';
    case 'retry':
      return flow.check
        ? 'Check again'
        : flow.request === 'rebuild'
          ? 'Retry rebuild'
          : 'Retry update';
    default:
      return 'Update now';
  }
}

/** What the person agrees to before an update interrupts anything. */
export function updateConfirmation(flow: UpdateFlow): {
  title: string;
  message: string;
  confirmLabel: string;
} {
  const sessions = named(flow, 'session').map((entry) => entry.name);
  const servers = named(flow, 'dev_server');
  const approval = servers.filter((entry) => entry.needsApproval);
  const own = servers.filter((entry) => !entry.needsApproval);
  const turns = flow.blockers.includes('turn');
  const lines: string[] = [];
  if (turns) {
    const known = sessions.filter((name) => name !== 'another session');
    lines.push(
      known.length
        ? `The agent in ${quoted(known)} stops, and its current response may be incomplete.`
        : 'The running agent stops, and its current response may be incomplete.',
    );
  }
  if (servers.length) {
    const all = servers.map((entry) => entry.name);
    lines.push(
      servers.length === 1
        ? `${quoted(all)} goes offline during the update.`
        : servers.length === 2 && !turns
          ? 'Both go offline during the update.'
          : `${servers.length === 2 ? 'Both dev servers go' : 'All dev servers go'} offline.`,
    );
    if (own.length && !approval.length)
      lines.push(
        own.length === 1 ? 'It starts again on its own.' : 'They start again on their own.',
      );
    else if (own.length)
      lines.push(
        `${quoted(own.map((entry) => entry.name))} ${own.length === 1 ? 'starts again on its own' : 'start again on their own'}.`,
      );
    if (approval.length)
      lines.push(
        `${quoted(approval.map((entry) => entry.name))} ${
          approval.length === 1
            ? 'uses protected secrets and needs'
            : 'use protected secrets and need'
        } your approval first.`,
      );
    if (servers.some((entry) => entry.previews?.length)) lines.push('Preview links stay the same.');
  } else
    lines.push(
      flow.blockers.some((blocker) => blocker === 'dev_server' || blocker === 'preview')
        ? 'Dev servers and previews go offline during the restart and come back on their own. Preview links stay the same.'
        : 'The sandbox restarts when the new version is ready. This usually takes about a minute.',
    );
  return {
    title: turns
      ? 'Stop & update now?'
      : servers.length
        ? 'Update now and restart dev servers?'
        : 'Update sandbox now?',
    message: lines.join(' '),
    confirmLabel: turns ? 'Stop & update' : servers.length ? 'Update & restart' : 'Update now',
  };
}
