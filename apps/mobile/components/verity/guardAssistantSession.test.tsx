import { act, fireEvent, render } from '@testing-library/react-native';
import type { VerityClient } from '@verity/mobile';
import { Text } from '../ui';
import { guardAssistantSession } from './guardAssistantSession';

jest.mock('../../lib/verityConversation', () => ({ useAssistantSessionId: () => null }));

const Chat = guardAssistantSession(function Chat(_props: {
  client: VerityClient;
  sessionId: string;
}) {
  return <Text variant="bodySmall">Session transcript</Text>;
});

it('does not open a cold direct link while it checks the assistant identity', async () => {
  let finish!: (settings: Awaited<ReturnType<VerityClient['assistantSettings']>>) => void;
  const assistantSettings = jest.fn(
    () =>
      new Promise<Awaited<ReturnType<VerityClient['assistantSettings']>>>((resolve) => {
        finish = resolve;
      }),
  );
  const screen = await render(
    <Chat client={{ assistantSettings } as unknown as VerityClient} sessionId="assistant" />,
  );
  expect(screen.queryByText('Session transcript')).toBeNull();
  await act(async () => finish({ enabled: true, sessionId: 'assistant', grants: [] }));
  expect(screen.getByText('Open the floating V to talk to Verity.')).toBeTruthy();
  expect(screen.queryByText('Session transcript')).toBeNull();
});

it('retries an unavailable check and opens a regular session after it succeeds', async () => {
  const assistantSettings = jest
    .fn()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValue({
      enabled: true,
      sessionId: 'assistant',
      grants: [],
    });
  const screen = await render(
    <Chat client={{ assistantSettings } as unknown as VerityClient} sessionId="project" />,
  );
  expect(screen.queryByText('Session transcript')).toBeNull();
  await fireEvent.press(await screen.findByText('Retry opening session'));
  expect(await screen.findByText('Session transcript')).toBeTruthy();
});
