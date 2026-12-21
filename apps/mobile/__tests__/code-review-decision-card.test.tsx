import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { CodeReviewReceipt, VerityClient } from '@verity/mobile';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../hooks/useDeviceSignature', () => ({
  useDeviceSignature: () => ({
    unavailable: undefined,
    needsAdding: false,
    error: undefined,
    deciding: false,
    sheet: null,
    run: (act: () => Promise<unknown>) => void act(),
  }),
}));
jest.mock('../lib/approvalDevices', () => ({
  signWithThisDevice: jest.fn(
    async (_client: unknown, _projectId: string, build: (c: unknown) => unknown) => ({
      statement: build({
        safe: 'b'.repeat(64),
        signerKeyId: 'c'.repeat(64),
        now: Date.parse('2026-12-21T10:00:00Z'),
        random: (bytes: number) => new Uint8Array(bytes),
      }),
      signature: 'sig',
    }),
  ),
}));
import { CodeReviewDecisionCard } from '../components/session/CodeReviewDecisionCard';

const review = (state: CodeReviewReceipt['state']): CodeReviewReceipt => ({
  id: '11111111-1111-4111-8111-111111111111',
  state,
  round: 2,
  roundLimit: 3,
  branch: 'feat/retry',
  headSha: 'a'.repeat(40),
  findings: [
    {
      id: 'F1',
      severity: 'HIGH',
      text: 'Retries without backoff.',
      file: 'src/retry.ts',
      line: 42,
    },
    { id: 'F2', severity: 'LOW', text: 'Name is vague.' },
  ],
  triage: [{ findingId: 'F1', verdict: 'declined', reason: 'Bounded by three attempts.' }],
  secretFindings: [],
  error: null,
  decidedBy: null,
});

it('shows the upheld decline and sends it back for another round without a signature', async () => {
  const anotherRound = jest
    .fn()
    .mockResolvedValue({ ...review('disputed'), state: 'changes_requested' });
  const onDecided = jest.fn();
  const client = { codeReviews: { anotherRound, pass: jest.fn() } } as unknown as VerityClient;
  await render(
    <CodeReviewDecisionCard
      client={client}
      sessionId="s"
      projectId="p"
      review={review('disputed')}
      onDecided={onDecided}
    />,
  );
  await screen.findByText('Retries without backoff.');
  expect(screen.getByText('Agent: Bounded by three attempts.')).toBeTruthy();
  // Only the declined finding is the dispute.
  expect(screen.queryByText('Name is vague.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Fix it' }));
  await waitFor(() => expect(anotherRound).toHaveBeenCalledWith('s', review('disputed').id));
  expect(onDecided).toHaveBeenCalledWith(expect.objectContaining({ state: 'changes_requested' }));
});

it('passes at the round limit with a statement for exactly this receipt', async () => {
  const pass = jest.fn().mockResolvedValue({ ...review('round_limit'), state: 'overridden' });
  const client = { codeReviews: { anotherRound: jest.fn(), pass } } as unknown as VerityClient;
  await render(
    <CodeReviewDecisionCard
      client={client}
      sessionId="s"
      projectId="p"
      review={review('round_limit')}
      onDecided={jest.fn()}
    />,
  );
  expect(screen.getByText('Name is vague.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Pass as is · Face ID' }));
  await waitFor(() => expect(pass).toHaveBeenCalled());
  expect(pass.mock.calls[0][2].statement).toMatchObject({
    kind: 'code-review',
    projectId: 'p',
    reviewId: review('round_limit').id,
    headSha: 'a'.repeat(40),
    decision: 'pass',
  });
});

it('shows nothing for a review that waits for no one', async () => {
  const client = { codeReviews: {} } as unknown as VerityClient;
  await render(
    <CodeReviewDecisionCard
      client={client}
      sessionId="s"
      projectId="p"
      review={review('passed')}
      onDecided={jest.fn()}
    />,
  );
  expect(screen.queryByText('Review dispute')).toBeNull();
  expect(screen.queryByText('Review limit reached')).toBeNull();
});

it('offers to pass a review that could not run, without sending it back', async () => {
  const failed = {
    ...review('failed'),
    findings: [],
    triage: [],
    error: 'could not export the reviewed tree',
  };
  const pass = jest.fn().mockResolvedValue({ ...failed, state: 'overridden' });
  const anotherRound = jest.fn();
  const client = { codeReviews: { anotherRound, pass } } as unknown as VerityClient;
  await render(
    <CodeReviewDecisionCard
      client={client}
      sessionId="s"
      projectId="p"
      review={failed}
      onDecided={jest.fn()}
    />,
  );
  await screen.findByText('Review could not run');
  expect(
    screen.getByText('Error, may quote the branch: “could not export the reviewed tree”'),
  ).toBeTruthy();
  // Running it again is the agent's own next step, not the person's.
  expect(screen.queryByRole('button', { name: 'Allow one more round' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Pass without review · Face ID' }));
  await waitFor(() => expect(pass).toHaveBeenCalled());
  expect(pass.mock.calls[0][2].statement).toMatchObject({
    reviewId: failed.id,
    headSha: 'a'.repeat(40),
    decision: 'pass',
  });
  expect(anotherRound).not.toHaveBeenCalled();
});
