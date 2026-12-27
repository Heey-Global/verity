import { describe, expect, it } from 'vitest';
import { sandboxUpdateSchema } from '../sandbox-update-schema.js';
import {
  updateActionLabel,
  updateConfirmation,
  updatePresentation,
  type UpdateFlow,
} from './updatePresentation.js';

const flow = (overrides: Partial<UpdateFlow>): UpdateFlow => ({
  phase: 'waiting',
  attemptId: 'a',
  revision: 1,
  phaseSince: 0,
  targetVersion: 'v2.0.0',
  blockers: [],
  attention: { required: false },
  ...overrides,
});
const web = { kind: 'dev_server' as const, name: 'Website', previews: ['local' as const] };
const api = { kind: 'dev_server' as const, name: 'API' };
const session = { kind: 'session' as const, name: 'Improve navigation' };

describe('an update held by dev servers', () => {
  const waiting = flow({
    blockers: ['dev_server'],
    schedule: 'tonight',
    primaryAction: 'stop',
    activity: [web, api],
  });

  it('names them and offers to restart them, not to stop them for good', () => {
    expect(updatePresentation(waiting)).toEqual({
      title: 'Waiting for “Website” and “API”',
      detail:
        'The update starts tonight between 03:00 and 05:00 server time and restarts these dev servers.',
    });
    expect(updateActionLabel(waiting)).toBe('Update now & restart dev servers');
    expect(updateConfirmation(waiting)).toEqual({
      title: 'Update now and restart dev servers?',
      message:
        'Both go offline during the update. They start again on their own. Preview links stay the same.',
      confirmLabel: 'Update & restart',
    });
  });

  // A promise to restart everything would be false for a server whose approval ran out.
  it('says which one needs an approval before it starts again', () => {
    const { message } = updateConfirmation({
      ...waiting,
      activity: [web, { ...api, needsApproval: true }],
    });
    expect(message).toBe(
      'Both go offline during the update. “Website” starts again on its own. “API” uses protected secrets and needs your approval first. Preview links stay the same.',
    );
  });

  it('stays readable where names are not sent', () => {
    expect(updatePresentation({ ...waiting, activity: undefined })?.title).toBe(
      'Waiting for a dev server',
    );
    expect(
      updatePresentation({ ...waiting, activity: undefined, names: ['other project activity'] })
        ?.title,
    ).toBe('Waiting for a dev server');
  });
});

it('asks separately before it stops an agent', () => {
  const busy = flow({
    blockers: ['turn', 'dev_server'],
    primaryAction: 'stop',
    activity: [session, web, api],
  });
  expect(updatePresentation(busy)?.title).toBe('Waiting for “Improve navigation”');
  expect(updateActionLabel(busy)).toBe('Stop & update now');
  expect(updateConfirmation(busy)).toMatchObject({
    title: 'Stop & update now?',
    confirmLabel: 'Stop & update',
  });
  expect(updateConfirmation(busy).message).toContain(
    'The agent in “Improve navigation” stops, and its current response may be incomplete.',
  );
});

it('turns an unfinished activity check into a wait and then one retry', () => {
  const checking = flow({ blockers: ['unknown'], check: { state: 'checking', since: 0 } });
  expect(updatePresentation(checking)?.title).toBe('Waiting for activity check…');
  expect(updateActionLabel(checking)).toBe('Checking…');
  const ended = flow({
    blockers: ['unknown'],
    check: { state: 'timed_out', since: 0 },
    primaryAction: 'retry',
  });
  expect(updatePresentation(ended)?.title).toBe('Couldn’t confirm project activity');
  expect(updateActionLabel(ended)).toBe('Check again');
});

it('promises a running sandbox only when it runs', () => {
  const failed = flow({ phase: 'failed', reasonCode: 'build', primaryAction: 'retry' });
  expect(updatePresentation(failed, 0, true)?.detail).toBe(
    'The new version couldn’t be built. Your current sandbox keeps running.',
  );
  const ended = flow({ check: { state: 'timed_out', since: 0 } });
  expect(updatePresentation(ended, 0, true)?.detail).toContain('keeps running');
  expect(updatePresentation(ended, 0, false)?.detail).not.toContain('running');
  expect(updatePresentation(failed, 0, false)?.detail).toBe('The new version couldn’t be built.');
});

it('leaves out a time estimate the server did not measure', () => {
  const building = flow({ phase: 'building' });
  expect(updatePresentation(building, 360_000)?.detail).toBe(
    '6 min elapsed. You can keep working in the current version.',
  );
  expect(
    updatePresentation(
      { ...building, build: { step: 'Building', estimatedRemainingSeconds: 230 } },
      360_000,
    )?.detail,
  ).toContain('about 4 min left');
});

// A field a newer server extends must not cost the app the whole lifecycle.
it('drops an activity or check it cannot read and keeps the rest', () => {
  const parsed = sandboxUpdateSchema.shape.lifecycle.parse({
    ...flow({ blockers: ['dev_server'] }),
    activity: [{ kind: 'robot', name: 'x' }],
    check: { state: 'later', since: 0 },
  });
  expect(parsed).toMatchObject({ phase: 'waiting', blockers: ['dev_server'] });
  expect(parsed?.activity).toBeUndefined();
  expect(parsed?.check).toBeUndefined();
});
