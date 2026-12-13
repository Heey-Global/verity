const mockClient = {
  getProject: jest.fn(),
  getProjectTeam: jest.fn(async () => ({ members: [{ userId: 'u1' }, { userId: 'u2' }] })),
  safeSecrets: {
    list: jest.fn(async () => ({ viewerId: 'u1', secrets: [] as { name: string }[] })),
  },
};
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));
jest.mock('../../lib/client', () => ({ createVerityClient: () => mockClient }));
jest.mock('../../lib/safeSecrets', () => ({
  ...jest.requireActual('../../lib/safeSecrets'),
  safeKeyChanged: jest.fn(async () => false),
  createSafeSecret: jest.fn(async (_client: unknown, input: { name: string }) => ({
    id: 's1',
    name: input.name,
  })),
}));
jest.mock('../../hooks/useAttachmentImageSource', () => ({ useAttachmentImageSource: () => null }));
jest.mock('../../hooks/useAttachmentMenuAnchor', () => ({
  useAttachmentMenuAnchor: () => () => undefined,
}));

import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pressable } from 'react-native';

import { createSafeSecret } from '../../lib/safeSecrets';
import { Composer, type ComposerProps } from './Composer';
import { PastedSecretGate, withoutValue } from './PastedSecretGuard';

// Assembled at run time, so no key-shaped literal sits in the sources.
const stripeKey = 'sk_' + 'live_' + 'aZ3kQ9mW2xR7tY5uP8vB4nC6';
const message = `Use ${stripeKey} for checkout`;

function props(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return {
    value: message,
    onChangeText: jest.fn(),
    onSend: jest.fn(),
    canSend: true,
    placeholder: 'Message this agent…',
    voiceState: 'idle',
    onMic: jest.fn(),
    secretProjectId: 'shop',
    ...overrides,
  };
}

const manage = { viewer: { canManage: true, isAdministrator: false } };
const code = { viewer: { canManage: false, isAdministrator: false, canCode: true } };

// Each test starts from the same answers: a resolution set by one must not leak into the next.
beforeEach(() => {
  jest.clearAllMocks();
  mockClient.getProject.mockReset();
  mockClient.safeSecrets.list.mockReset().mockResolvedValue({ viewerId: 'u1', secrets: [] });
});

it('stores a pasted key as a secret and leaves only its name in the message', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  mockClient.safeSecrets.list.mockResolvedValue({
    viewerId: 'u1',
    secrets: [{ name: 'STRIPE_SECRET_KEY' }],
  });
  const p = props();
  const screen = await render(<Composer {...p} />);
  expect(screen.getAllByText('Stripe live key in your message').length).toBeGreaterThan(0);

  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  expect(p.onSend).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getAllByText('Save as secret').length).toBeGreaterThan(1));

  const [sheetSave] = screen.getAllByRole('button', { name: 'Save as secret' }).slice(-1);
  await fireEvent.press(sheetSave!);
  // The name is free: the project already has one of the suggested name.
  expect(await screen.findByDisplayValue('STRIPE_SECRET_KEY_2')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Save secret' }));

  await waitFor(() =>
    expect(createSafeSecret).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ projectId: 'shop', name: 'STRIPE_SECRET_KEY_2', value: stripeKey }),
    ),
  );
  const named = 'Use secret `STRIPE_SECRET_KEY_2` for checkout';
  expect(p.onChangeText).toHaveBeenCalledWith(named);
  // The caller's send reads its own draft: sending before it holds the name
  // would send the value after all.
  expect(p.onSend).not.toHaveBeenCalled();
  await screen.rerender(<Composer {...p} value={named} />);
  // Send was already pressed, so the message goes out once it names the secret.
  await waitFor(() => expect(p.onSend).toHaveBeenCalledTimes(1));
});

it('only replaces the value when stored from the hint, while the message is still written', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  mockClient.safeSecrets.list.mockResolvedValue({ viewerId: 'u1', secrets: [] });
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save as secret' }));
  expect(await screen.findByDisplayValue('STRIPE_SECRET_KEY')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Save secret' }));

  const named = 'Use secret `STRIPE_SECRET_KEY` for checkout';
  await waitFor(() => expect(p.onChangeText).toHaveBeenCalledWith(named));
  await screen.rerender(<Composer {...p} value={named} />);
  expect(p.onSend).not.toHaveBeenCalled();
});

it('only warns a person who may not add project secrets, and sends when they insist', async () => {
  mockClient.getProject.mockResolvedValue(code);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove value' })).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Save as secret' })).toBeNull();
  expect(mockClient.safeSecrets.list).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: 'Send anyway' }));
  expect(p.onSend).toHaveBeenCalledTimes(1);
  // Seen once, the same value does not ask again.
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  expect(p.onSend).toHaveBeenCalledTimes(2);
});

it('removes the value on request', async () => {
  mockClient.getProject.mockResolvedValue(code);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Remove value' }));
  expect(p.onChangeText).toHaveBeenCalledWith('Use for checkout');
  expect(p.onSend).not.toHaveBeenCalled();
});

it.each([
  ['ordinary text', 'Revert 9f0214614333156630629d00604ca2217fa76c28 please'],
  ['a value that only might be a key', 'Store aZ3kQ9mW2xR7tY5uP8vB4nC6dE1fG0hJ in the cache'],
])('sends %s without asking', async (_label, value) => {
  const p = props({ value });
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  expect(p.onSend).toHaveBeenCalledTimes(1);
});

it('warns without a project, where nothing can be stored', async () => {
  const p = props({ secretProjectId: null });
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  expect(await screen.findByRole('button', { name: 'Remove value' })).toBeTruthy();
  expect(mockClient.getProject).not.toHaveBeenCalled();
});

it('keeps the rest of the message as written when it removes a value', () => {
  const code = `config:\n    token: ${stripeKey}\n    retries:  3\n`;
  expect(withoutValue(code, stripeKey)).toBe('config:\n    token: \n    retries:  3\n');
  expect(withoutValue(`Use ${stripeKey} now`, stripeKey)).toBe('Use now');
  expect(withoutValue(`${stripeKey} now`, stripeKey)).toBe('now');
  expect(withoutValue(`Use ${stripeKey}`, stripeKey)).toBe('Use');
});

it('never stores into the project of a conversation the composer showed before', async () => {
  // The next project's rights are still being read: until they are, nothing is stored.
  mockClient.getProject
    .mockResolvedValueOnce(manage)
    .mockReturnValueOnce(new Promise(() => undefined));
  const p = props();
  const screen = await render(<Composer {...p} />);
  expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeTruthy();

  await screen.rerender(<Composer {...p} secretProjectId="other" />);
  expect(screen.queryByRole('button', { name: 'Save as secret' })).toBeNull();
  await waitFor(() => expect(mockClient.getProject).toHaveBeenLastCalledWith('other'));
  expect(screen.queryByRole('button', { name: 'Save as secret' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
});

it('leaves Send to the person when the message cannot go out once the secret is saved', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  mockClient.safeSecrets.list.mockResolvedValue({ viewerId: 'u1', secrets: [] });
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getAllByText('Save as secret').length).toBeGreaterThan(1));
  const [sheetSave] = screen.getAllByRole('button', { name: 'Save as secret' }).slice(-1);
  await fireEvent.press(sheetSave!);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save secret' }));

  const named = 'Use secret `STRIPE_SECRET_KEY` for checkout';
  await waitFor(() => expect(p.onChangeText).toHaveBeenCalledWith(named));
  // An earlier message is still on its way.
  await screen.rerender(<Composer {...p} value={named} sending />);
  await screen.rerender(<Composer {...p} value={named} />);
  expect(p.onSend).not.toHaveBeenCalled();
});

it('does not reopen the add sheet by itself after it closed with the project', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save as secret' }));
  expect(await screen.findByRole('button', { name: 'Save secret' })).toBeTruthy();

  // The conversation locks, then opens again, with the value still in it.
  await screen.rerender(<Composer {...p} disabled />);
  expect(screen.queryByRole('button', { name: 'Save secret' })).toBeNull();
  await screen.rerender(<Composer {...p} />);
  expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save secret' })).toBeNull();
});

it("leaves Send anyway to the caller's gate while an earlier message is on its way", async () => {
  mockClient.getProject.mockResolvedValue(code);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await screen.findByRole('button', { name: 'Send anyway' });
  await screen.rerender(<Composer {...p} sending />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send anyway' }));
  expect(p.onSend).not.toHaveBeenCalled();
});

it('keeps the add sheet open while the draft changes behind it', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save as secret' }));
  expect(await screen.findByRole('button', { name: 'Save secret' })).toBeTruthy();
  // A dictated word lands while the sheet is open, and for a moment the key is gone.
  await screen.rerender(<Composer {...p} value="Use" />);
  await screen.rerender(<Composer {...p} />);
  expect(screen.getByRole('button', { name: 'Save secret' })).toBeTruthy();
  expect(mockClient.getProject).toHaveBeenCalledTimes(1);
});

it('names the secret in the draft as it is when the save completes', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  let finish: (() => void) | undefined;
  jest.mocked(createSafeSecret).mockImplementationOnce(
    (_client, input) =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 's1', name: input.name } as never);
      }),
  );
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save as secret' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Save secret' }));
  await waitFor(() => expect(finish).toBeDefined());

  // A dictated word lands while the secret is being saved.
  await screen.rerender(<Composer {...p} value={`${message} today`} />);
  await act(async () => finish?.());
  expect(p.onChangeText).toHaveBeenLastCalledWith(
    'Use secret `STRIPE_SECRET_KEY` for checkout today',
  );
});

it('reads once that a person may not store, however often the key comes and goes', async () => {
  mockClient.getProject.mockResolvedValue(code);
  const p = props();
  const screen = await render(<Composer {...p} />);
  expect(await screen.findByRole('button', { name: 'Remove' })).toBeTruthy();
  await screen.rerender(<Composer {...p} value="Use" />);
  await screen.rerender(<Composer {...p} />);
  await screen.findByRole('button', { name: 'Remove' });
  expect(mockClient.getProject).toHaveBeenCalledTimes(1);
});

it('reads again after a failed read instead of settling for a warning', async () => {
  mockClient.getProject.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(manage);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await waitFor(() => expect(mockClient.getProject).toHaveBeenCalledTimes(1));
  await screen.rerender(<Composer {...p} value="Use" />);
  await screen.rerender(<Composer {...p} />);
  expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeTruthy();
});

it('tries a failed read again when Send asks, and offers to store once it answers', async () => {
  mockClient.getProject.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(manage);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await waitFor(() => expect(mockClient.getProject).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getAllByText('Save as secret').length).toBeGreaterThan(1));
  expect(mockClient.getProject).toHaveBeenCalledTimes(2);
});

it('reads a project again after the composer showed another one in between', async () => {
  mockClient.getProject
    .mockResolvedValueOnce(manage)
    .mockReturnValueOnce(new Promise(() => undefined))
    .mockResolvedValue(manage);
  const p = props();
  const screen = await render(<Composer {...p} />);
  expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeTruthy();
  await screen.rerender(<Composer {...p} secretProjectId="other" />);
  await waitFor(() => expect(mockClient.getProject).toHaveBeenLastCalledWith('other'));
  await screen.rerender(<Composer {...p} />);
  expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeTruthy();
});

it('does not send a draft that lost the value while the secret was being saved', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  let finish: (() => void) | undefined;
  jest.mocked(createSafeSecret).mockImplementationOnce(
    (_client, input) =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 's1', name: input.name } as never);
      }),
  );
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(screen.getAllByText('Save as secret').length).toBeGreaterThan(1));
  const [sheetSave] = screen.getAllByRole('button', { name: 'Save as secret' }).slice(-1);
  await fireEvent.press(sheetSave!);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save secret' }));
  await waitFor(() => expect(finish).toBeDefined());

  // The person rewrote the message meanwhile; the value is gone from it.
  await screen.rerender(<Composer {...p} value="Never mind" />);
  await act(async () => finish?.());
  await screen.rerender(<Composer {...p} value="Never mind" />);
  expect(p.onSend).not.toHaveBeenCalled();
});

it('asks again in the next conversation of the same project', async () => {
  mockClient.getProject.mockResolvedValue(code);
  const p = props({ secretConversationId: 'a' });
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Send anyway' }));
  expect(p.onSend).toHaveBeenCalledTimes(1);

  // The split view shows the next session in the same field.
  await screen.rerender(<Composer {...p} secretConversationId="b" />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  expect(await screen.findByRole('button', { name: 'Send anyway' })).toBeTruthy();
  expect(p.onSend).toHaveBeenCalledTimes(1);
});

it('does not write a save that ends after the conversation changed', async () => {
  mockClient.getProject.mockResolvedValue(manage);
  let finish: (() => void) | undefined;
  jest.mocked(createSafeSecret).mockImplementationOnce(
    (_client, input) =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 's1', name: input.name } as never);
      }),
  );
  const p = props({ secretConversationId: 'a' });
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save as secret' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Save secret' }));
  await waitFor(() => expect(finish).toBeDefined());

  await screen.rerender(<Composer {...p} secretConversationId="b" />);
  await act(async () => finish?.());
  expect(p.onChangeText).not.toHaveBeenCalled();
});

it('sends without asking once the person chose Ignore on the hint', async () => {
  // As agreed: the question is for a value the person has not looked at yet.
  mockClient.getProject.mockResolvedValue(code);
  const p = props();
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Ignore' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  expect(p.onSend).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Send anyway' })).toBeNull();
});

it('asks about each credential before Send anyway sends them all', async () => {
  mockClient.getProject.mockResolvedValue(code);
  const githubToken = 'gh' + 'p_' + 'aZ3kQ9mW2xR7tY5uP8vB4nC6dE1fG0hJ2kL4';
  const p = props({ value: `${message} and ${githubToken}` });
  const screen = await render(<Composer {...p} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Send anyway' }));
  expect(p.onSend).not.toHaveBeenCalled();
  expect((await screen.findAllByText('GitHub token in your message')).length).toBeGreaterThan(1);

  await fireEvent.press(screen.getByRole('button', { name: 'Send anyway' }));
  expect(p.onSend).toHaveBeenCalledTimes(1);
});

it('names a known key in the hint before a value that only might be one', async () => {
  mockClient.getProject.mockResolvedValue(code);
  const p = props({ value: `Cache aZ3kQ9mW2xR7tY5uP8vB4nC6dE1fG0hJ then ${message}` });
  const screen = await render(<Composer {...p} />);
  expect(screen.getByText('Stripe live key in your message')).toBeTruthy();
  expect(screen.queryByText('Possible key in your message')).toBeNull();
});

describe('a field outside the composer, as on the meeting screen', () => {
  function Field({ value, onSend }: { value: string; onSend: () => void }) {
    return (
      <PastedSecretGate value={value} onChangeText={jest.fn()} onSend={onSend}>
        {(send) => (
          <Pressable accessibilityRole="button" accessibilityLabel="Add note" onPress={send} />
        )}
      </PastedSecretGate>
    );
  }

  it('warns, asks before sending a key, and sends when the person insists', async () => {
    const onSend = jest.fn();
    const screen = await render(<Field value={message} onSend={onSend} />);
    expect(screen.getByText('Stripe live key in your message')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add note' }));
    expect(onSend).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByRole('button', { name: 'Send anyway' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    // No project: nothing is read, and nothing offers to store.
    expect(mockClient.getProject).not.toHaveBeenCalled();
  });

  it('sends ordinary text straight away', async () => {
    const onSend = jest.fn();
    const screen = await render(<Field value="Decide on the launch date" onSend={onSend} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add note' }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  // No test renders the meeting screen with a key in it, so this reads the screen's
  // source: a field that submits around the gate would send a pasted key unasked.
  it('sends every meeting note and question through the gate', () => {
    const source = readFileSync(
      join(__dirname, '..', '..', 'app', 'meeting', '[sessionId].tsx'),
      'utf8',
    );
    const gates = source.match(/<PastedSecretGate\b[\s\S]*?<\/PastedSecretGate>/gu) ?? [];
    // The note and question in the narrow and the wide layout, and the recovered note.
    expect(
      gates.map(
        (gate) =>
          /Add a meeting note|AskVerityField|Ask Verity about this meeting|Save recovered note/u.exec(
            gate,
          )?.[0],
      ),
    ).toEqual([
      'Add a meeting note',
      'Ask Verity about this meeting',
      'Save recovered note',
      'Add a meeting note',
      'AskVerityField',
    ]);
    for (const gate of gates) {
      expect(gate).toMatch(/(?:onPress|onSubmit)=\{send\}/u);
      // Inside, the sender is only the gate's `onSend`; the field itself sends `send`.
      expect(gate.match(/\b(?:submitNote|askQuestion|openResearch)\b/gu)).toHaveLength(1);
    }
    // Outside the gates the note and question senders are only defined, never used.
    const outside = gates.reduce((rest, gate) => rest.replace(gate, ''), source);
    expect(outside.match(/\bsubmitNote\b/gu)).toEqual(['submitNote']);
    expect(outside.match(/\baskQuestion\b/gu)).toEqual(['askQuestion']);
    expect(outside.match(/openResearch\(insightQuestion\b/gu)).toEqual([
      'openResearch(insightQuestion',
    ]);
  });
});
