import { expect, it, vi } from 'vitest';
import { VerityApiError, type VerityClient } from '../api.js';
import { FakeTransport } from '../live/testing.js';
import { SessionModel } from './session.js';

function setup() {
  const settle = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  const decidePermission = vi.fn(
    (_session: string, toolUseId: string) =>
      new Promise((resolve, reject) => {
        settle.set(toolUseId, {
          resolve: () => resolve({ sessionId: 's1', toolUseId, decided: true }),
          reject,
        });
      }),
  );
  const client = {
    decidePermission,
    getActivity: vi.fn().mockResolvedValue({ busy: false, queued: [] }),
  } as unknown as VerityClient;
  const model = new SessionModel({ client, sessionId: 's1', transport: new FakeTransport() });
  return { model, decidePermission, settle };
}

// The stream replaces an answered card before its POST returns. Dropping the answer to
// the next card then is silent: nothing is sent and no error appears.
it('sends the answer to the next card while the previous one is still being sent', async () => {
  const { model, decidePermission, settle } = setup();
  const first = model.decidePermission('first', { behavior: 'allow', scope: 'session' });
  const second = model.decidePermission('second', { behavior: 'allow', scope: 'session' });
  expect(decidePermission.mock.calls.map((call) => call[1])).toEqual(['first', 'second']);
  expect([...model.state.decidingPermissions]).toEqual(['first', 'second']);

  settle.get('first')!.resolve();
  await first;
  // The first answer's end must not unlock the card that is still being sent.
  expect([...model.state.decidingPermissions]).toEqual(['second']);
  settle.get('second')!.resolve();
  await second;
  expect(model.state.decidingPermissions.size).toBe(0);
  model.stop();
});

it('keeps the failure of one card when another answer succeeds later', async () => {
  const { model, settle } = setup();
  const first = model.decidePermission('first', { behavior: 'allow' });
  const second = model.decidePermission('second', { behavior: 'allow' });
  settle.get('second')!.reject(new VerityApiError(500, 'boom'));
  await second;
  settle.get('first')!.resolve();
  await first;
  expect(model.state.permissionError).toContain('boom');
  model.stop();
});
