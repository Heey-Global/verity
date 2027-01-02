import type { AgentEvent } from '@verity/events';
import { describe, expect, it } from 'vitest';

import {
  pendingPermissionRequestsFromProjection,
  PERMISSION_INPUT_MAX_BYTES,
  requestInitiatorFromProjection,
} from './session-inbox-facts.js';

const prompt: AgentEvent = { t: 'prompt', text: 'Build the form' };
const steer: AgentEvent = { t: 'prompt', text: 'Use the imprint text', steered: true };
const permission = (id: string, input: unknown): AgentEvent => ({
  t: 'permission',
  id,
  tool: 'verity_http_request',
  input,
  riskClass: 'ask',
});

describe('pendingPermissionRequestsFromProjection', () => {
  it('describes only prompts the conductor still has open, in its order', () => {
    const events = [
      prompt,
      permission('old', { url: 'https://a.example' }),
      permission('a', { url: 'https://api.exa.ai' }),
      permission('b', { host: 'example.org' }),
    ];
    expect(pendingPermissionRequestsFromProjection(events, ['b', 'a'])).toEqual([
      {
        toolUseId: 'b',
        tool: 'verity_http_request',
        riskClass: 'ask',
        input: { host: 'example.org' },
      },
      {
        toolUseId: 'a',
        tool: 'verity_http_request',
        riskClass: 'ask',
        input: { url: 'https://api.exa.ai' },
      },
    ]);
  });

  it('omits ids without an event in the current turn instead of guessing', () => {
    // A linked-session approval has an id but no permission event; a prompt from
    // an earlier turn must not be revived by a matching id.
    const events = [permission('earlier', {}), prompt];
    expect(pendingPermissionRequestsFromProjection(events, ['earlier', 'link-1'])).toEqual([]);
  });

  it('keeps steering inside the current turn', () => {
    const events = [prompt, permission('a', { ok: true }), steer];
    expect(pendingPermissionRequestsFromProjection(events, ['a'])).toHaveLength(1);
  });

  it('drops an input too large to ride on every summary', () => {
    const big = { body: 'x'.repeat(PERMISSION_INPUT_MAX_BYTES) };
    const [request] = pendingPermissionRequestsFromProjection(
      [prompt, permission('a', big)],
      ['a'],
    );
    expect(request).toEqual({ toolUseId: 'a', tool: 'verity_http_request', riskClass: 'ask' });
    const [small] = pendingPermissionRequestsFromProjection(
      [prompt, permission('a', { body: 'short' })],
      ['a'],
    );
    expect(small?.input).toEqual({ body: 'short' });
  });
});

describe('requestInitiatorFromProjection', () => {
  it('names whoever opened the current turn, not a later steering prompt', () => {
    const events = [
      { t: 'prompt', text: 'old', initiatedBy: { userId: 'alex' } },
      { t: 'prompt', text: 'new', initiatedBy: { userId: 'mara' } },
      { t: 'prompt', text: 'steer', steered: true, initiatedBy: { userId: 'alex' } },
    ] as AgentEvent[];
    expect(requestInitiatorFromProjection(events)).toBe('mara');
    expect(
      requestInitiatorFromProjection([{ t: 'prompt', text: 'x' }] as AgentEvent[]),
    ).toBeUndefined();
  });
});
