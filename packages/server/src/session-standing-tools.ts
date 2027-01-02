/** Tools that run without an approval card when the calling session belongs to the
 *  calling project: they read Verity's own records for that project or write only
 *  to the session's own lists, and none of them reaches outside Verity.
 *  The tasks tool cannot delete, app help reads a static catalog, and the network
 *  status tool only reports a destination decision a person already made. */
export const PROJECT_SESSION_STANDING_TOOLS: ReadonlySet<string> = new Set([
  'verity_memory_append',
  'verity_secret_output',
  'verity_list_linked_sessions',
  'verity_repairs',
  'verity_qa_analysis',
  'verity_project_inquiry',
  'verity_tasks',
  'verity_app_help',
  'verity_show_preview',
  'verity_network',
]);
