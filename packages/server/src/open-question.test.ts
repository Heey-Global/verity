import { sessionProjectionEvents, type AgentEvent } from '@verity/events';
import { describe, expect, it } from 'vitest';
import { openQuestionFromLog, sessionRests } from './open-question.js';
import { deriveSessionStatus } from './status.js';

const prompt: AgentEvent = { t: 'prompt', text: 'Build the form' };
const steer: AgentEvent = { t: 'prompt', text: 'Use the imprint text', steered: true };
const choices: AgentEvent = {
  t: 'choices',
  question: 'Which validation library?',
  options: [{ label: 'Zod', recommended: true }, { label: 'Valibot' }],
};
const completed: AgentEvent = { t: 'status', state: 'completed' };
const result = (asksUser?: true): AgentEvent => ({
  t: 'result',
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 },
  stopReason: 'end_turn',
  ...(asksUser === undefined ? {} : { asksUser }),
});
const log = (...events: AgentEvent[]) => events.map((event, at) => ({ seq: at + 1, event }));

describe('openQuestionFromLog', () => {
  it('finds offered choices with their content', () => {
    expect(openQuestionFromLog(log(prompt, choices, result(), completed))).toEqual({
      seq: 2,
      choices: {
        question: 'Which validation library?',
        options: [{ label: 'Zod', recommended: true }, { label: 'Valibot' }],
      },
    });
  });

  it('finds a question asked in prose', () => {
    expect(openQuestionFromLog(log(prompt, result(true), completed))).toEqual({ seq: 2 });
  });

  it('leaves the log-derived status alone', () => {
    // Linked-session progress and vulnerability fixes read that status as "the
    // turn is done"; a polite closing question must not stall them.
    expect(deriveSessionStatus([prompt, result(true), completed])).toBe('completed');
  });

  it.each([
    ['choices', choices],
    ['prose', result(true)],
  ])('treats the next prompt as the answer to %s, but not steering', (_name, asked) => {
    expect(openQuestionFromLog(log(prompt, asked, steer, completed))).toBeDefined();
    expect(openQuestionFromLog(log(prompt, asked, completed, prompt, completed))).toBeUndefined();
  });

  it.each<[string, AgentEvent[]]>([
    ['an ordinary completion', [result(), completed]],
    // The agent went on after background work and ended without asking.
    ['an earlier result of the same turn', [result(true), result(), completed]],
    ['a crash', [result(true), { t: 'status', state: 'crashed' }]],
    ['an interrupted turn', [choices, { t: 'interrupted' }]],
    ['a running turn', [choices, { t: 'status', state: 'running' }]],
    ['open background work', [{ t: 'task', id: 'a', phase: 'started' }, result(true)]],
  ])('sees no question in %s', (_name, events) => {
    expect(openQuestionFromLog(log(prompt, ...events))).toBeUndefined();
  });

  it('answers the same from the slice the overview loads', () => {
    // The summary only ever sees the narrowed log. An event kind the rule reads
    // but the projection drops would silently remove every such question from Home.
    for (const asked of [choices, result(true)]) {
      const full: AgentEvent[] = [prompt, { t: 'text', delta: 'Pick one' }, asked, completed];
      expect(openQuestionFromLog(log(...sessionProjectionEvents(full)))).toBeDefined();
    }
  });
});

describe('sessionRests', () => {
  it('counts a running turn and a queued message, but not maintenance', () => {
    const maintenance = { isBusy: (_id: string, o?: { turnOnly?: boolean }) => !o?.turnOnly };
    expect(sessionRests(maintenance, 's')).toBe(true);
    expect(sessionRests({ isBusy: () => true }, 's')).toBe(false);
    expect(sessionRests({ isBusy: () => false, queuedCount: () => 1 }, 's')).toBe(false);
  });
});
