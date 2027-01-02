import { brokeredExecutionClaimId } from './brokered-http-consumption.js';
import { parseBrokeredDopplerBinding } from './brokered-doppler-binding.js';
import {
  missingSecurityBoundaryMessage,
  requestRunnerSupervisor,
  runSupervisorTrustedCli,
} from '@verity/session';
import { join } from 'node:path';

import type { TrustedCliOutputStore } from './trusted-cli-output.js';
import type { McpGatewayDeps } from './mcp-gateway.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';
import type { createBrokeredHttpTool } from './brokered-http-tool.js';
import type { createTrustedCliTool } from './trusted-cli-tool.js';

type BrokeredHttpTool = ReturnType<typeof createBrokeredHttpTool>;
type TrustedCliTool = ReturnType<typeof createTrustedCliTool>;

export function createMcpGatewayToolExecutor(options: {
  brokeredHttpTool: BrokeredHttpTool;
  trustedCliTool: TrustedCliTool;
  trustedCliOutput?: TrustedCliOutputStore;
  /** Root containing one supervisor runtime directory per project. */
  runnerRoot?: string | undefined;
  runTrustedCli?: typeof runSupervisorTrustedCli | undefined;
  googleSlides?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
      }) => Promise<unknown>)
    | undefined;
  googleDocs?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
      }) => Promise<unknown>)
    | undefined;
  googleSheets?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
      }) => Promise<unknown>)
    | undefined;
  matrix?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
        approvedByCard?: boolean;
      }) => Promise<unknown>)
    | undefined;
  gmail?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
      }) => Promise<unknown>)
    | undefined;
  googleCalendar?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
      }) => Promise<unknown>)
    | undefined;
  googleContacts?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
      }) => Promise<unknown>)
    | undefined;
  googleDrive?:
    | ((input: {
        projectId: string;
        sessionId: string;
        turnId: string;
        invocationId: string;
        request: unknown;
        approvedByCard?: boolean;
      }) => Promise<unknown>)
    | undefined;
}): McpGatewayDeps['invokeTool'] {
  const runTrustedCli = options.runTrustedCli ?? runSupervisorTrustedCli;
  const runnerRoot = options.runnerRoot;
  return async ({
    projectId,
    sessionId,
    turnId,
    callId,
    invocationId,
    toolName,
    request,
    approvedByCard,
    executionClaimId,
    authorizationSnapshot,
    deviceApproval,
  }) => {
    if (toolName === 'verity_secret_output') {
      if (options.trustedCliOutput === undefined) throw new Error('trusted CLI output unavailable');
      const input = request as { invocationId?: string; cursor?: number };
      if (input.invocationId === undefined) {
        // A page cursor without its run is a malformed read, not a request for the listing.
        if (input.cursor !== undefined) throw new Error('cursor requires invocationId');
        return options.trustedCliOutput.list({ projectId, sessionId });
      }
      return options.trustedCliOutput.read(
        { projectId, sessionId },
        input.invocationId,
        input.cursor,
      );
    }
    if (toolName === 'verity_secret_run') {
      if (runnerRoot === undefined) throw new Error('trusted CLI execution is unavailable');
      return await options.trustedCliTool(
        projectId,
        sessionId,
        turnId,
        {
          id: callId,
          consumptionId: executionClaimId ?? brokeredExecutionClaimId(invocationId),
          name: 'verity_secret_run',
          input: request,
          ...(deviceApproval === undefined ? {} : { deviceApproval }),
          ...(authorizationSnapshot === undefined
            ? {}
            : { approvedBinding: parseBrokeredDopplerBinding(authorizationSnapshot) }),
        },
        (input, streamOptions) => runTrustedCli(join(runnerRoot, projectId), input, streamOptions),
      );
    }
    if (toolName === 'verity_http_request') {
      return await options.brokeredHttpTool(projectId, sessionId, turnId, {
        id: callId,
        consumptionId: executionClaimId ?? brokeredExecutionClaimId(invocationId),
        name: 'verity_http_request',
        input: request,
        ...(deviceApproval === undefined ? {} : { deviceApproval }),
        ...(authorizationSnapshot === undefined
          ? {}
          : { approvedBinding: parseBrokeredDopplerBinding(authorizationSnapshot) }),
      });
    }
    if (toolName === 'verity_google_slides') {
      if (options.googleSlides === undefined) throw new Error('Google Slides is unavailable');
      return options.googleSlides({ projectId, sessionId, turnId, invocationId, request });
    }
    if (toolName === 'verity_google_docs') {
      if (options.googleDocs === undefined) throw new Error('Google Docs is unavailable');
      return options.googleDocs({ projectId, sessionId, turnId, invocationId, request });
    }
    if (toolName === 'verity_google_sheets') {
      if (options.googleSheets === undefined) throw new Error('Google Sheets is unavailable');
      return options.googleSheets({ projectId, sessionId, turnId, invocationId, request });
    }
    if (toolName === 'verity_google_contacts') {
      if (options.googleContacts === undefined) throw new Error('Google Contacts is unavailable');
      return options.googleContacts({ projectId, sessionId, turnId, invocationId, request });
    }
    if (toolName === 'verity_google_calendar') {
      if (options.googleCalendar === undefined) throw new Error('Google Calendar is unavailable');
      return options.googleCalendar({ projectId, sessionId, turnId, invocationId, request });
    }
    if (toolName === 'verity_matrix') {
      if (options.matrix === undefined) throw new Error('Matrix is unavailable');
      return options.matrix({
        projectId,
        sessionId,
        turnId,
        invocationId,
        request,
        ...(approvedByCard === undefined ? {} : { approvedByCard }),
      });
    }
    if (toolName === 'verity_gmail') {
      if (options.gmail === undefined) throw new Error('Gmail is unavailable');
      return options.gmail({ projectId, sessionId, turnId, invocationId, request });
    }
    if (toolName === 'verity_google_drive') {
      if (options.googleDrive === undefined) throw new Error('Google Drive is unavailable');
      return options.googleDrive({
        projectId,
        sessionId,
        turnId,
        invocationId,
        request,
        ...(approvedByCard === undefined ? {} : { approvedByCard }),
      });
    }
    if (toolName === 'verity_knowledge') {
      throw new Error('knowledge tools are unavailable');
    }
    if (
      toolName === 'verity_memory_append' ||
      toolName === 'verity_remove_checkouts' ||
      toolName === 'verity_diagnostics' ||
      toolName === 'verity_docker' ||
      toolName === 'verity_list_sessions' ||
      toolName === 'verity_session_handoff' ||
      toolName === 'verity_session_progress' ||
      toolName === 'verity_recent_session_messages' ||
      toolName === 'verity_publish_session_progress' ||
      toolName === 'verity_project_inquiry' ||
      toolName === 'verity_session_coordinate' ||
      toolName === 'verity_send_session_message' ||
      toolName === 'verity_list_linked_sessions' ||
      toolName === 'verity_start_planning' ||
      toolName === 'verity_present_plan' ||
      toolName === 'verity_end_planning' ||
      toolName === 'verity_present_mockups' ||
      toolName === 'verity_complete_mockups' ||
      toolName === 'verity_show_preview' ||
      toolName === 'verity_repairs' ||
      toolName === 'verity_assistant' ||
      toolName === 'verity_qa_analysis' ||
      toolName === 'verity_tasks' ||
      toolName === 'verity_app_help' ||
      toolName === 'verity_vulnerabilities' ||
      toolName === 'verity_network' ||
      toolName === 'verity_network_shares' ||
      toolName === 'verity_scheduling'
    ) {
      // Not served from here. Most need the conductor and the route's session projection,
      // neither of which exists in the composition that builds this executor, so `buildServer`
      // intercepts them ahead of it — the same reason `requestApproval` is bound there.
      // `verity_app_help` needs neither, but is answered there next to the tasks tool so all
      // session-scoped Verity tools share one authorization and invocation path. A call
      // reaching this branch means that seam is missing, which is a composition fault and not
      // something a retry fixes.
      throw new Error('control-plane session tools are unavailable');
    }
    toolName satisfies never;
    throw new Error('unsupported MCP gateway tool');
  };
}

export const SCRIPT_ISOLATION_UNAVAILABLE_MESSAGE =
  "Worktree entry scripts are unavailable in this project's Sandbox: its container runtime " +
  'cannot enforce the filesystem boundary for approved scripts. The request ' +
  'was not shown for approval and nothing ran. Run an installed executable without ' +
  '`entryScript` instead, or use a container runtime with script isolation support.';

/**
 * Refuse a `verity_secret_run` entry script before its approval card is raised when the
 * project's Sandbox reports it cannot confine one. The supervisor and the spawn broker
 * refuse the same request on their own, so
 * this only moves the refusal ahead of a card whose answer could not change the outcome.
 *
 * Starting planning also requires an affirmative managed-configuration and planning
 * capability before changing session state.
 *
 * For entry scripts, only an explicit `scriptIsolation: false` refuses. A supervisor that predates the field
 * started only after the helper's probe passed, and an unreachable supervisor fails the call
 * on its own after approval, exactly as before this check existed.
 */
export function createTrustedCliPreflight(options: {
  runnerRoot: string;
  requestStatus?: (socketPath: string) => Promise<Record<string, unknown>>;
}): NonNullable<McpGatewayDeps['authorizeCall']> {
  const requestStatus =
    options.requestStatus ??
    ((socketPath: string) => requestRunnerSupervisor(socketPath, { kind: 'status' }));
  return async ({ projectId, toolName, request }) => {
    if (toolName === 'verity_start_planning') {
      const status = await requestStatus(join(options.runnerRoot, projectId, 'supervisor.sock'));
      const missing = missingSecurityBoundaryMessage(status, {
        persistentSessionHomes: false,
        planning: true,
      });
      if (missing !== undefined)
        throw new ControlPlaneSessionToolError(`Planning is unavailable: ${missing}.`);
      return;
    }
    if (toolName !== 'verity_secret_run') return;
    if (
      typeof request !== 'object' ||
      request === null ||
      (request as { entryScript?: unknown }).entryScript === undefined
    ) {
      return;
    }
    let status: Record<string, unknown>;
    try {
      status = await requestStatus(join(options.runnerRoot, projectId, 'supervisor.sock'));
    } catch {
      return;
    }
    if (status['scriptIsolation'] === false) {
      throw new ControlPlaneSessionToolError(SCRIPT_ISOLATION_UNAVAILABLE_MESSAGE);
    }
  };
}
