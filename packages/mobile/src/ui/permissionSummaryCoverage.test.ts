import { readFileSync } from 'node:fs';

import { END_PLANNING_TOOL, planningToolName } from '@verity/events';
import { describe, expect, it } from 'vitest';

// A tool the summaries do not know reaches the operator as "Allow verity_x?" over a
// list of fields: readable, but not words. Each tool the server can ask about
// needs a summariser; the ones without one yet are listed here, and the list may
// only shrink. Without this, a new server tool ships with no summary and nobody
// notices until an approval card reads like a form.
const NOT_YET_SUMMARIZED: readonly string[] = [
  'verity_app_help',
  'verity_assistant',
  'verity_complete_mockups',
  'verity_google_contacts',
  'verity_google_docs',
  'verity_google_drive',
  'verity_google_sheets',
  'verity_google_slides',
  'verity_memory_append',
  'verity_network',
  'verity_present_mockups',
  'verity_project_inquiry',
  'verity_qa_analysis',
  'verity_repairs',
  'verity_secret_output',
  'verity_list_linked_sessions',
  'verity_session_coordinate',
  'verity_start_planning',
  'verity_tasks',
  'verity_vulnerabilities',
];

/** Agent tools outside the server that still reach an approval card. */
const AGENT_TOOLS = ['ExitPlanMode'];

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The tool names of the server's `TOOL_SCHEMAS`, read from its source. */
function serverTools(): string[] {
  const source = read('../../../server/src/mcp-gateway.ts');
  const start = source.indexOf('const TOOL_SCHEMAS = {');
  if (start < 0) throw new Error('TOOL_SCHEMAS not found');
  let depth = 0;
  let end = start;
  for (let at = source.indexOf('{', start); at < source.length; at++) {
    if (source[at] === '{') depth++;
    if (source[at] === '}' && --depth === 0) {
      end = at;
      break;
    }
  }
  const body = source.slice(start, end);
  return [...body.matchAll(/^ {2}(\w+):/gmu)].map((match) => match[1] ?? '');
}

/** The tools `permissionSummary` words, read from the branches it takes. */
function summarizedTools(): Set<string> {
  const source = read('./permissionSummary.ts');
  const names = new Set([...source.matchAll(/tool === '(\w+)'/gu)].map((match) => match[1] ?? ''));
  if (source.includes('planning === END_PLANNING_TOOL')) names.add(END_PLANNING_TOOL);
  for (const match of source.matchAll(/planning === '(\w+)'/gu)) names.add(match[1] ?? '');
  return names;
}

function summarized(tool: string, names: ReadonlySet<string>): boolean {
  if (names.has(tool)) return true;
  const planning = planningToolName(tool);
  return planning !== undefined && names.has(planning);
}

describe('permissionSummary coverage', () => {
  const tools = serverTools();
  const names = summarizedTools();

  it('reads the server tools it guards', () => {
    expect(tools).toContain('verity_diagnostics');
    expect(tools.length).toBeGreaterThan(20);
  });

  it('words every tool the server can ask about, apart from the listed gaps', () => {
    const missing = [...tools, ...AGENT_TOOLS].filter(
      (tool) => !summarized(tool, names) && !NOT_YET_SUMMARIZED.includes(tool),
    );
    expect(missing).toEqual([]);
  });

  it('only lists gaps that are still gaps', () => {
    // A tool that gained a summary leaves the list, so the list only shrinks.
    const stale = NOT_YET_SUMMARIZED.filter(
      (tool) => summarized(tool, names) || !tools.includes(tool),
    );
    expect(stale).toEqual([]);
  });

  it('words the agent tools that reach approval cards', () => {
    for (const tool of AGENT_TOOLS) expect(summarized(tool, names)).toBe(true);
  });
});
