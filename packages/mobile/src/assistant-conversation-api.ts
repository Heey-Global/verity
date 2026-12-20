import {
  assistantConversationSchema,
  assistantDeliverySchema,
  type AssistantAnswerRequest,
  type AssistantConversation,
  type AssistantDelivery,
  type AssistantMessageRequest,
} from '@verity/events';
import { z } from 'zod';

export function assistantConversationClient(
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  return {
    /** The conversation with Verity as phone and Watch show it (docs/assistant.md). A
     * member who is not an administrator gets a 403. */
    async assistantConversation(
      this: void,
      options: { after?: number; waitMs?: number; signal?: AbortSignal } = {},
    ): Promise<AssistantConversation> {
      // With both, the server holds the read until the conversation moves past `after`.
      const query =
        options.after !== undefined && options.waitMs !== undefined
          ? `?after=${String(options.after)}&waitMs=${String(options.waitMs)}`
          : '';
      const res = await request(`/assistant/conversation${query}`, {
        method: 'GET',
        ...(options.signal ? { signal: options.signal } : {}),
      });
      return assistantConversationSchema.parse(await res.json());
    },

    async assistantApprovalInput(this: void, id: string): Promise<unknown> {
      const res = await request(`/assistant/conversation/approvals/${encodeURIComponent(id)}`, {
        method: 'GET',
      });
      return z.object({ input: z.unknown() }).parse(await res.json()).input;
    },

    /** Sends what the user said or typed. Replaying a `requestId` never sends twice:
     * the reply then says `delivered: false`. */
    async sendAssistantMessage(
      this: void,
      body: AssistantMessageRequest,
    ): Promise<AssistantDelivery> {
      const res = await request('/assistant/conversation/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return assistantDeliverySchema.parse(await res.json());
    },

    /** Answers the open question. A question already answered elsewhere or replaced
     * is a 409 with code `answered` or `stale_question`. */
    async answerAssistantQuestion(
      this: void,
      body: AssistantAnswerRequest,
    ): Promise<AssistantDelivery> {
      const res = await request('/assistant/conversation/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return assistantDeliverySchema.parse(await res.json());
    },
  };
}
