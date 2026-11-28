import type { FastifyReply, FastifyRequest } from 'fastify';
import { JSON_RPC_VERSION, type McpGatewayResponse } from './mcp-gateway-response.js';

/**
 * How long a tool call may run as a plain JSON answer before the gateway switches to an
 * event stream. Well below the 60 s an MCP client gives a POST to produce response headers
 * (Claude Code aborts it with "The operation timed out."), and long enough that every call
 * which needs no card still gets an ordinary JSON response with its own status code.
 */
export const MCP_GATEWAY_STREAM_AFTER_MS = 5_000;

/** Interval between keepalives on a held stream. Each one is real traffic for every idle
 *  reaper between the agent and the Server, and a progress notification for a client that
 *  asked for them, which resets its own tool idle timer. */
export const MCP_GATEWAY_STREAM_HEARTBEAT_MS = 15_000;

export interface McpGatewayStreamTiming {
  streamAfterMs?: number;
  heartbeatMs?: number;
}

interface StreamableCall {
  id: string | number;
  progressToken?: string | number;
}

/** A `tools/call` request whose caller accepts an event stream as its answer. */
function streamableCall(request: FastifyRequest): StreamableCall | undefined {
  const accept = request.headers.accept;
  if (typeof accept !== 'string' || !accept.toLowerCase().includes('text/event-stream'))
    return undefined;
  const body = request.body as
    | { method?: unknown; id?: unknown; params?: { _meta?: { progressToken?: unknown } } }
    | null
    | undefined;
  if (body === null || typeof body !== 'object' || body.method !== 'tools/call') return undefined;
  if (typeof body.id !== 'string' && typeof body.id !== 'number') return undefined;
  const token = body.params?._meta?.progressToken;
  return {
    id: body.id,
    ...(typeof token === 'string' || typeof token === 'number' ? { progressToken: token } : {}),
  };
}

/** The JSON-RPC message an answer becomes on a stream that already committed to 200. */
function streamedMessage(response: McpGatewayResponse, id: string | number): unknown {
  const body = response.body as { jsonrpc?: unknown } | undefined;
  if (body !== null && typeof body === 'object' && body.jsonrpc === JSON_RPC_VERSION) return body;
  // Only a bare HTTP refusal (the turn's bearer retired while the call waited) has no
  // JSON-RPC shape. Its status can no longer be sent, so it is carried as a protocol error.
  const reason = (response.body as { error?: unknown } | undefined)?.error;
  return {
    jsonrpc: JSON_RPC_VERSION,
    id,
    error: {
      code: -32001,
      message: `Request refused (HTTP ${String(response.status)}${typeof reason === 'string' ? `: ${reason}` : ''}).`,
    },
  };
}

function sseMessage(message: unknown): string {
  return `event: message\ndata: ${JSON.stringify(message)}\n\n`;
}

/**
 * Send a gateway answer, streaming it when the call is held open long enough to outlive
 * the caller's patience for response headers.
 *
 * A call that needs a permission card is parked until a person decides it. MCP clients
 * bound the wait for the first response byte (Claude Code: 60 s), so a card answered after
 * that, or answered in time but followed by a slow tool, used to end in a client-side
 * timeout. The client then hung up, the hang-up withdrew the card, and the call was lost
 * with nothing to tell the agent whether it ran. Streamable HTTP lets a POST be answered
 * with `text/event-stream`, so once a call has been pending for
 * {@link MCP_GATEWAY_STREAM_AFTER_MS} the headers go out at once and the answer follows as
 * a single SSE message when it is ready. The approval wait itself is unchanged: the same
 * request stays open, so a late approval still lands on exactly this call and cannot run
 * twice, and a caller that does hang up still cancels the card.
 */
export async function replyWithGatewayResponse(
  request: FastifyRequest,
  reply: FastifyReply,
  pending: Promise<McpGatewayResponse>,
  timing: McpGatewayStreamTiming = {},
): Promise<unknown> {
  const call = streamableCall(request);
  let switchTimer: NodeJS.Timeout | undefined;
  const switched =
    call === undefined
      ? undefined
      : await Promise.race([
          pending.then(
            () => false,
            () => false,
          ),
          new Promise<boolean>((resolve) => {
            switchTimer = setTimeout(
              () => resolve(true),
              timing.streamAfterMs ?? MCP_GATEWAY_STREAM_AFTER_MS,
            );
          }),
        ]);
  clearTimeout(switchTimer);
  if (call === undefined || switched !== true || reply.raw.destroyed) {
    const response = await pending;
    reply.code(response.status);
    // MCP acknowledges a notification with an empty 202. Returning undefined from an
    // async handler leaves the reply unsent and returning null writes the four bytes
    // `null`, so send the empty payload explicitly and hand Fastify the reply itself.
    return response.body === undefined ? reply.send() : response.body;
  }

  reply.hijack();
  const raw = reply.raw;
  // Fastify no longer owns this response. A socket that fails mid-stream must not surface
  // as an unhandled error; the caller's disconnect already cancels the held call.
  raw.on('error', () => undefined);
  const write = (chunk: string): void => {
    if (!raw.destroyed && !raw.writableEnded) raw.write(chunk);
  };
  raw.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    // Tells a buffering proxy in front of the Server to pass the stream through.
    'x-accel-buffering': 'no',
  });
  // A comment, not a message: the client ignores it, but it carries the headers and a
  // first byte through every hop at once instead of on the first heartbeat.
  write(': waiting for the tool call to finish\n\n');
  let progress = 0;
  const heartbeat = setInterval(() => {
    if (call.progressToken === undefined) {
      write(': keepalive\n\n');
      return;
    }
    progress += 1;
    write(
      sseMessage({
        jsonrpc: JSON_RPC_VERSION,
        method: 'notifications/progress',
        params: {
          progressToken: call.progressToken,
          progress,
          message: 'Still waiting: an approval or the tool itself has not finished yet.',
        },
      }),
    );
  }, timing.heartbeatMs ?? MCP_GATEWAY_STREAM_HEARTBEAT_MS);
  try {
    const response = await pending;
    write(sseMessage(streamedMessage(response, call.id)));
  } catch (error) {
    request.log.error({ err: error }, 'mcp gateway streamed call failed');
    write(
      sseMessage({
        jsonrpc: JSON_RPC_VERSION,
        id: call.id,
        error: { code: -32603, message: 'Internal error' },
      }),
    );
  } finally {
    clearInterval(heartbeat);
    if (!raw.destroyed && !raw.writableEnded) raw.end();
  }
  return undefined;
}
