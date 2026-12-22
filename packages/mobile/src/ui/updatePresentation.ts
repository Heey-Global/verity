import type { SandboxUpdate } from '../api.js';
const causes: Record<string, string> = {
  storage: 'There isn’t enough free space to build the new version.',
  build: 'The new image couldn’t be built.',
  recovery: 'A service did not restart after the update.',
  unavailable: 'The sandbox service is temporarily unavailable.',
  stalled: 'The previous operation did not finish in time.',
};
export function updatePresentation(
  flow: NonNullable<SandboxUpdate['lifecycle']>,
  now = Date.now(),
) {
  const { phase, queue, build, targetVersion } = flow;
  const minutes = Math.floor(Math.max(0, now - flow.phaseSince) / 60000);
  const elapsed = minutes ? String(minutes) + ' min elapsed' : 'Just started';
  const eta = build?.estimatedRemainingSeconds;
  switch (phase) {
    case 'scheduled':
      return {
        title: 'Update scheduled',
        detail:
          flow.schedule === 'tonight'
            ? 'Tonight · 03:00–05:00 server time.'
            : 'Verity will update when the project is idle.',
      };
    case 'waiting': {
      const name = flow.names?.[0];
      const subject =
        name && name !== 'another session'
          ? '“' + name + '”'
          : flow.blockers.includes('turn')
            ? 'another session'
            : flow.blockers.includes('dev_server')
              ? 'a dev server'
              : 'project activity';
      return {
        title: 'Waiting for ' + subject + ' to finish',
        detail: 'The update starts automatically when the project is idle.',
      };
    }
    case 'queued':
      return {
        title: queue
          ? 'Queued · ' + String(queue.position) + ' of ' + String(queue.total)
          : 'Queued',
        detail: 'Verity will start the build automatically when a slot is free.',
      };
    case 'building':
      return {
        title: 'Building new version',
        detail: [
          build?.step,
          elapsed,
          eta ? 'about ' + String(Math.ceil(eta / 60)) + ' min left' : null,
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'switching':
      return {
        title: 'Switching to new version',
        detail: 'The sandbox is restarting. This usually takes about a minute.',
      };
    case 'updated':
      return {
        title: targetVersion ? 'Updated to v' + targetVersion.replace(/^v/, '') : 'Updated',
        detail: 'The sandbox is ready.',
      };
    case 'failed':
      return {
        title: flow.reasonCode === 'recovery' ? 'Update recovery failed' : 'Update failed',
        detail: causes[flow.reasonCode ?? ''] ?? 'Verity couldn’t complete the update.',
      };
    default:
      return null;
  }
}
