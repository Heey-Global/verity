import { expect, it } from 'vitest';
import type { ToolCall } from '../happy/message.js';
import { wikiProposalToolView } from './wikiProposalTool.js';

const proposalId = '0f8b7a52-6f3e-4d55-9b0a-3c1e2d4f5a6b';
const tool: ToolCall = {
  name: 'mcp__verity__verity_wiki_propose',
  state: 'completed',
  input: { mode: 'inline', title: 'Device pairing', changes: [] },
  createdAt: 0,
  startedAt: 0,
  completedAt: 1,
  description: null,
  result: {
    content: [
      {
        text: JSON.stringify({
          proposalId,
          projectId: 'p',
          proposed: ['devices.md'],
          skipped: [],
          status: 'awaiting_review',
        }),
      },
    ],
  },
};

it('turns a proposal made in chat into a card that opens its review', () => {
  expect(wikiProposalToolView(tool)).toEqual({
    proposalId,
    projectId: 'p',
    title: 'Device pairing',
    pages: 1,
  });
  // The tool's legacy name carries the operation in its input.
  expect(
    wikiProposalToolView({
      ...tool,
      name: 'verity_knowledge',
      input: { operation: 'propose_wiki', mode: 'inline', title: 'Device pairing' },
    }),
  ).toMatchObject({ proposalId });
});

it.each([
  ['a call still running', { state: 'running' as const }],
  ['a maintenance run', { input: { mode: 'maintenance', title: 'x' } }],
  ['a failed call', { result: { isError: true, content: [{ text: 'nope' }] } }],
  [
    'nothing new to propose',
    { result: { proposalId: null, projectId: 'p', proposed: [], status: 'nothing_new' } },
  ],
  [
    'a server that does not say the project',
    { result: { proposalId, proposed: [], status: 'awaiting_review' } },
  ],
  ['another tool', { name: 'mcp__verity__verity_wiki_read_page' }],
])('shows no card for %s', (_label, change) => {
  expect(wikiProposalToolView({ ...tool, ...change })).toBeUndefined();
});
