import type { AgentEvent } from '@verity/events';
import { describe, expect, it, vi } from 'vitest';

import {
  ASSISTANT_MODEL,
  PREVIOUS_ASSISTANT_MODELS,
  moveAssistantToFastModel,
  watchAssistantTiming,
  type AssistantModelMoveDeps,
} from './assistant-conversation-runtime.js';

function moveDeps(model: string, overrides: Partial<AssistantModelMoveDeps> = {}) {
  let current = model;
  const store = {
    getSession: vi.fn(async () => ({ model: current })),
    getSessionBackendStates: vi.fn(async () => [{ backendSessionId: 'old-thread' }]),
    setSessionModel: vi.fn(async (_id: string, next: string) => {
      current = next;
      return true;
    }),
    deleteSessionBackendStates: vi.fn(async () => undefined),
  };
  const deps = {
    store: store as unknown as AssistantModelMoveDeps['store'],
    isBusy: () => false,
    available: async () => true,
    runBackendHandoff: (_id: string, handoff: () => Promise<boolean>) => handoff(),
    closeSession: vi.fn(),
    log: { info: vi.fn(), warn: vi.fn() },
    ...overrides,
  };
  return { deps, store, model: () => current };
}

describe('assistant model move', () => {
  it('moves an idle session from every former default to Sonnet and drops its resume handles', async () => {
    // Anchored on the list itself: a former default dropped from it would leave its
    // sessions on a model the picker no longer offers, with every turn still succeeding.
    expect(PREVIOUS_ASSISTANT_MODELS).not.toContain(ASSISTANT_MODEL);
    expect(PREVIOUS_ASSISTANT_MODELS.length).toBeGreaterThan(0);
    for (const previous of PREVIOUS_ASSISTANT_MODELS) {
      const { deps, store, model } = moveDeps(previous);
      await moveAssistantToFastModel(deps, 'assistant');
      expect(model()).toBe(ASSISTANT_MODEL);
      expect(store.deleteSessionBackendStates).toHaveBeenCalledWith('assistant');
      expect(deps.closeSession).toHaveBeenCalledWith('old-thread');
    }
  });

  it('leaves a session already on the assistant model untouched', async () => {
    const { deps, store, model } = moveDeps(ASSISTANT_MODEL);
    await moveAssistantToFastModel(deps, 'assistant');
    expect(model()).toBe(ASSISTANT_MODEL);
    expect(store.deleteSessionBackendStates).not.toHaveBeenCalled();
  });

  it('leaves the model alone while busy, when Sonnet is not offered, or on another model', async () => {
    for (const [model, overrides] of [
      [PREVIOUS_ASSISTANT_MODELS[0]!, { isBusy: () => true }],
      [PREVIOUS_ASSISTANT_MODELS[0]!, { available: async () => false }],
      ['codex/default', {}],
    ] as const) {
      const moved = moveDeps(model, overrides);
      await moveAssistantToFastModel(moved.deps, 'assistant');
      expect(moved.model()).toBe(model);
    }
  });

  it('restores the model and keeps the request going when the handles cannot be dropped', async () => {
    const previous = PREVIOUS_ASSISTANT_MODELS[0]!;
    const { deps, store, model } = moveDeps(previous);
    store.deleteSessionBackendStates.mockRejectedValueOnce(new Error('db'));
    await expect(moveAssistantToFastModel(deps, 'assistant')).resolves.toBeUndefined();
    expect(model()).toBe(previous);
    expect(deps.log.warn).toHaveBeenCalled();
  });
});

describe('assistant message timing', () => {
  it('logs the first reaction and the end of the turn the message started', () => {
    vi.useFakeTimers();
    try {
      let publish: (event: AgentEvent) => void = () => undefined;
      const log = { info: vi.fn(), warn: vi.fn() };
      watchAssistantTiming(
        (_id, listener) => {
          publish = (event) => listener({ seq: 1, ts: 0, event });
          return () => undefined;
        },
        log,
        { sessionId: 'assistant', requestId: 'req-1', prompt: 'What is open?' },
      );
      // An earlier turn still finishing is not this message's.
      publish({ t: 'text', delta: 'earlier' });
      vi.advanceTimersByTime(300);
      publish({ t: 'prompt', text: 'What is open?' });
      vi.advanceTimersByTime(900);
      publish({ t: 'tool_call', id: 'c', name: 'verity_tasks', input: {} });
      vi.advanceTimersByTime(1_800);
      publish({
        t: 'result',
        stopReason: 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 },
      });
      expect(log.info).toHaveBeenCalledWith(
        {
          sessionId: 'assistant',
          requestId: 'req-1',
          outcome: 'result',
          firstMs: 1_200,
          firstAnswerMs: undefined,
          queueMs: 300,
          promptSeq: 1,
          doneMs: 3_000,
        },
        'verity: assistant message timing',
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it('distinguishes tools and nested text from the first visible answer before turn completion', () => {
    vi.useFakeTimers();
    try {
      let publish: (event: AgentEvent) => void = () => undefined;
      const log = { info: vi.fn(), warn: vi.fn() };
      const timing = watchAssistantTiming(
        (_id, listener) => {
          publish = (event) => listener({ seq: 42, ts: Date.now(), event });
          return () => undefined;
        },
        log,
        { sessionId: 'assistant', requestId: 'watch-1', prompt: 'Hello' },
      );
      vi.advanceTimersByTime(200);
      publish({ t: 'prompt', text: 'Hello' });
      vi.advanceTimersByTime(100);
      publish({ t: 'tool_call', id: 't', name: 'verity_tasks', input: {} });
      publish({ t: 'text', delta: 'nested', parentToolId: 't' });
      publish({ t: 'text', delta: '   ' });
      expect(log.info).not.toHaveBeenCalled();
      vi.advanceTimersByTime(400);
      publish({ t: 'text', delta: 'Hello back' });
      expect(log.info).toHaveBeenCalledExactlyOnceWith(
        {
          sessionId: 'assistant',
          requestId: 'watch-1',
          promptSeq: 42,
          firstAnswerMs: 700,
          queueMs: 200,
        },
        'verity: assistant first answer',
      );
      publish({ t: 'text', delta: ' again' });
      expect(log.info).toHaveBeenCalledTimes(1);
      timing.cancel();
    } finally {
      vi.useRealTimers();
    }
  });
});
