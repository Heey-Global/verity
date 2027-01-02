import type { AgentEvent } from '@verity/events';
import { describe, expect, it } from 'vitest';
import { QuestionTail } from './question-tail.js';

const text = (delta: string, parentToolId?: string): AgentEvent => ({
  t: 'text',
  delta,
  ...(parentToolId === undefined ? {} : { parentToolId }),
});
const result = (stopReason = 'end_turn'): AgentEvent => ({
  t: 'result',
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 },
  stopReason,
});

function verdict(events: AgentEvent[], end = result()): boolean {
  const tail = new QuestionTail();
  for (const event of events) expect(tail.observe(event)).toBe(event);
  return (tail.observe(end) as { asksUser?: true }).asksUser === true;
}

describe('QuestionTail', () => {
  it.each([
    ['a question', [text('I can do that. Which branch?')], true],
    ['a question split across deltas', [text('Which bra'), text('nch'), text('?')], true],
    ['closing markdown after the question mark', [text('Ready — **shall I proceed?**\n')], true],
    ['an ordinary completion', [text('All done.')], false],
    ['a question the agent went on from', [text('Why? '), text('Because of X.')], false],
    ['a subagent’s question', [text('Should I delete this?', 'tool-7')], false],
    ['a subagent speaking after the question', [text('Proceed?'), text('Done.', 'tool-7')], true],
    ['no prose at all', [], false],
  ])('judges %s', (_name, events, asks) => {
    expect(verdict(events)).toBe(asks);
  });

  it('asks nothing when the turn was cancelled', () => {
    expect(verdict([text('Proceed?')], result('cancelled'))).toBe(false);
  });

  it('forgets a question the operator answered by steering', () => {
    const tail = new QuestionTail();
    tail.observe(text('Proceed?'));
    tail.answered();
    expect(tail.observe(result())).not.toHaveProperty('asksUser');
  });

  it('judges each result by the prose since the previous one', () => {
    const tail = new QuestionTail();
    tail.observe(text('Proceed?'));
    expect(tail.observe(result())).toHaveProperty('asksUser', true);
    expect(tail.observe(result())).not.toHaveProperty('asksUser');
  });
});
