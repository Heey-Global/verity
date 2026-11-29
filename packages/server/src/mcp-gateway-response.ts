import { isRichMcpToolResult } from './mcp-tool-result.js';

export const JSON_RPC_VERSION = '2.0';

export interface McpGatewayResponse {
  status: number;
  /** Absent for a notification, which is acknowledged with an empty 202. */
  body?: unknown;
}

export function jsonRpcResult(id: string | number | null, result: unknown): McpGatewayResponse {
  return { status: 200, body: { jsonrpc: JSON_RPC_VERSION, id, result } };
}

export function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
): McpGatewayResponse {
  return { status: 200, body: { jsonrpc: JSON_RPC_VERSION, id, error: { code, message } } };
}

/** A tool failure is an MCP *result*, not a protocol error: the model is meant to read it
 *  and decide what to do, the way it reads a 404 from `verity_http_request`. */
export function toolError(id: string | number | null, message: string): McpGatewayResponse {
  return jsonRpcResult(id, { content: [{ type: 'text', text: message }], isError: true });
}

export function toolSuccess(id: string | number | null, result: unknown): McpGatewayResponse {
  if (isRichMcpToolResult(result)) return jsonRpcResult(id, { content: result.content });
  return jsonRpcResult(id, { content: [{ type: 'text', text: JSON.stringify(result) }] });
}
