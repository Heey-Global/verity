import { planningToolName } from '@verity/mobile';

import type { IconName } from '../Icon';
import { verdictLeading, type FirewallVerdict } from '../network/firewallLeading';
import type { Leading } from '../ui';

/**
 * The icon of every approval, by tool: what the request is about at a glance,
 * the same on the card above the composer and everywhere it is listed. A tool
 * not named here gets the neutral tool icon rather than a guess.
 */
const TOOL_ICONS: Readonly<Record<string, IconName>> = {
  verity_http_request: 'key',
  verity_secret_run: 'key',
  verity_docker: 'server',
  verity_diagnostics: 'activity',
  verity_publish_session_progress: 'send',
  verity_session_progress: 'bar-chart-2',
  verity_recent_session_messages: 'message-square',
  verity_send_session_message: 'message-circle',
  verity_session_handoff: 'share',
  verity_session_coordinate: 'link',
  verity_list_sessions: 'list',
  verity_project_inquiry: 'help-circle',
  verity_matrix: 'message-circle',
  verity_gmail: 'mail',
  verity_google_calendar: 'calendar',
  verity_scheduling: 'calendar',
  verity_knowledge: 'book-open',
  verity_memory_append: 'bookmark',
  verity_package_install: 'package',
  verity_network_shares: 'folder',
  verity_network: 'globe',
  verity_tasks: 'check-square',
  Bash: 'terminal',
  Write: 'file-plus',
  Edit: 'edit-3',
  MultiEdit: 'edit-3',
  NotebookEdit: 'edit-3',
  Read: 'file-text',
  WebFetch: 'globe',
  WebSearch: 'search',
  ExitPlanMode: 'clipboard',
};

export const UNKNOWN_TOOL_ICON: IconName = 'tool';

export function approvalIcon(tool: string): IconName {
  // Planning tools arrive with and without the MCP prefix.
  if (planningToolName(tool) !== undefined) return 'clipboard';
  const bare = tool.replace(/^mcp__verity__/u, '');
  return TOOL_ICONS[bare] ?? TOOL_ICONS[tool] ?? UNKNOWN_TOOL_ICON;
}

/** The tile of an approval: the tool's icon with the request's state as its mark. */
export function approvalLeading(tool: string, verdict: FirewallVerdict = 'requested'): Leading {
  return verdictLeading(approvalIcon(tool), verdict);
}
