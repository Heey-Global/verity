import type { EmergencyStopState } from '@verity/mobile';

import { emergencyResumeMessage, emergencyStopNotice } from './safeEmergencyStop';

type Stopped = Extract<EmergencyStopState, { stopped: true }>;
const now = new Date('2026-12-13T16:00:00');
const since = new Date('2026-12-13T14:32:00').toISOString();
const manual = (personId: string): Stopped => ({
  projectId: 'shop',
  stopped: true,
  sequence: 3,
  since,
  cause: { kind: 'manual', personId },
});
const canary: Stopped = { ...manual('x'), cause: { kind: 'canary', secretId: 'backup' } };
const names = {
  viewerId: 'anna',
  person: (id: string) => (id === 'sam' ? 'Sam Weber' : undefined),
  secret: (id: string) => (id === 'backup' ? 'STRIPE_BACKUP_KEY' : undefined),
};

it('says who stopped the secrets, the viewer as "You"', () => {
  expect(emergencyStopNotice(manual('anna'), names, now).message).toMatch(/^You stopped /);
  expect(emergencyStopNotice(manual('sam'), names, now).message).toMatch(/^Sam Weber stopped /);
  // Someone who has left the project is still accounted for, without a guessed name.
  expect(emergencyStopNotice(manual('gone'), names, now).message).toMatch(
    /^Someone with Manage stopped /,
  );
});

it('names the canary that fired, or says a canary did when it is not listed', () => {
  const notice = emergencyStopNotice(canary, names, now);
  expect(notice.title).toBe('Canary triggered');
  expect(notice.message).toMatch(/^At \S+ an agent tried to use STRIPE_BACKUP_KEY\./);
  const unnamed = { ...canary, cause: { kind: 'canary' as const, secretId: 'other' } };
  expect(emergencyStopNotice(unnamed, names, now).message).toContain('use a canary secret.');
});

it('asks to find out why before resuming after a canary, not after a manual stop', () => {
  expect(emergencyResumeMessage(canary, names)).toContain('Find out first why');
  expect(emergencyResumeMessage(manual('anna'), names)).not.toContain('Find out first');
});
